from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, insert, select
from sqlalchemy.orm import Session

from app.models import Assignment, FinalScore, Item, Score, User

PROMPT_PREVIEW_CHARS = 200


@dataclass(frozen=True, slots=True)
class ItemRow:
    """The columns the items table shows; the long texts stay in the database."""

    id: int
    external_id: str
    model_label: str
    status: str
    priority: int
    reviews_needed: int
    submitted_count: int
    disagreement: Decimal | None
    prompt_preview: str
    created_at: datetime


def existing_external_ids(db: Session, *, project_id: int, external_ids: list[str]) -> set[str]:
    """Which of ``external_ids`` the project already has, in one query."""
    if not external_ids:
        return set()
    return set(
        db.execute(
            select(Item.external_id).where(
                Item.project_id == project_id, Item.external_id.in_(external_ids)
            )
        ).scalars()
    )


def bulk_insert(db: Session, rows: list[dict[str, Any]]) -> None:
    if rows:
        db.execute(insert(Item), rows)


def list_page(
    db: Session,
    *,
    project_id: int,
    status: str | None,
    model_label: str | None,
    external_id_prefix: str | None,
    after_id: int | None,
    limit: int,
) -> list[ItemRow]:
    """Items of a project in id order.

    ``WHERE project_id = :p AND id > :after ORDER BY id`` walks ix_items_project_id, so a page
    costs the same however deep it is, and rows inserted during a walk (always with higher ids)
    can neither repeat nor hide a row that was already there.
    """
    statement = (
        select(
            Item.id,
            Item.external_id,
            Item.model_label,
            Item.status,
            Item.priority,
            Item.reviews_needed,
            Item.submitted_count,
            Item.disagreement,
            func.left(Item.prompt, PROMPT_PREVIEW_CHARS).label("prompt_preview"),
            Item.created_at,
        )
        .where(Item.project_id == project_id)
        .order_by(Item.id)
        .limit(limit)
    )
    if status is not None:
        statement = statement.where(Item.status == status)
    if model_label is not None:
        statement = statement.where(Item.model_label == model_label)
    if external_id_prefix:
        statement = statement.where(
            Item.external_id.startswith(external_id_prefix, autoescape=True)
        )
    if after_id is not None:
        statement = statement.where(Item.id > after_id)
    return [ItemRow(**row) for row in db.execute(statement).mappings()]


def get(db: Session, *, project_id: int, item_id: int) -> Item | None:
    return db.execute(
        select(Item).where(Item.id == item_id, Item.project_id == project_id)
    ).scalar_one_or_none()


def submitted_reviews(db: Session, item_id: int) -> list[tuple[Assignment, User]]:
    """Submitted assignments of an item with their reviewer, oldest first, in one query."""
    rows = db.execute(
        select(Assignment, User)
        .join(User, User.id == Assignment.reviewer_id)
        .where(Assignment.item_id == item_id, Assignment.status == "submitted")
        .order_by(Assignment.submitted_at, Assignment.id)
    )
    return [(row[0], row[1]) for row in rows]


def scores_of(db: Session, assignment_ids: list[int]) -> list[Score]:
    """Scores of several assignments in one query (via the assignment/criterion unique index)."""
    if not assignment_ids:
        return []
    return list(
        db.execute(
            select(Score)
            .where(Score.assignment_id.in_(assignment_ids))
            .order_by(Score.assignment_id, Score.criterion_id)
        ).scalars()
    )


def final_scores(db: Session, item_id: int) -> list[FinalScore]:
    return list(
        db.execute(
            select(FinalScore)
            .where(FinalScore.item_id == item_id)
            .order_by(FinalScore.criterion_id)
        ).scalars()
    )
