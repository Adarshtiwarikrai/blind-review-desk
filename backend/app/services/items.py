"""Read access to imported items for owners and adjudicators."""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Assignment, FinalScore, Item, Score, User
from app.pagination import PageParams, Slice, cut_page, decode_id_cursor, encode_cursor
from app.repos import items as items_repo
from app.repos.items import ItemRow


@dataclass(frozen=True, slots=True)
class Review:
    assignment: Assignment
    reviewer: User
    scores: list[Score]


@dataclass(frozen=True, slots=True)
class ItemView:
    item: Item
    reviews: list[Review]
    final_scores: list[FinalScore]


def list_items(
    db: Session,
    *,
    project_id: int,
    status: str | None,
    model_label: str | None,
    external_id_prefix: str | None,
    page: PageParams,
) -> Slice[ItemRow]:
    rows = items_repo.list_page(
        db,
        project_id=project_id,
        status=status,
        model_label=model_label,
        external_id_prefix=external_id_prefix,
        after_id=decode_id_cursor(page.cursor),
        limit=page.limit + 1,
    )
    return cut_page(rows, page.limit, lambda row: encode_cursor(row.id))


def get_item(db: Session, *, project_id: int, item_id: int) -> ItemView:
    """One item with its submitted reviews and final scores, in four queries whatever the
    number of reviews. An item of another project is 404."""
    item = items_repo.get(db, project_id=project_id, item_id=item_id)
    if item is None:
        raise ApiError.not_found()

    submitted = items_repo.submitted_reviews(db, item.id)
    scores_by_assignment: dict[int, list[Score]] = {}
    for score in items_repo.scores_of(db, [assignment.id for assignment, _ in submitted]):
        scores_by_assignment.setdefault(score.assignment_id, []).append(score)
    reviews = [
        Review(assignment, reviewer, scores_by_assignment.get(assignment.id, []))
        for assignment, reviewer in submitted
    ]
    return ItemView(item=item, reviews=reviews, final_scores=items_repo.final_scores(db, item.id))
