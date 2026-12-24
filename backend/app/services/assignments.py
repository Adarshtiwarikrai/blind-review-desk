"""The review queue: claiming an item and working on the assignment (docs/SPEC.md 3.5.1)."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Assignment, Criterion, Item, Project
from app.repos import assignments as assignments_repo
from app.repos import criteria as criteria_repo
from app.repos.assignments import Owned

# One retry: the unique indexes on assignments only fire when the same reviewer claims twice at
# the same moment, and after the other request has committed step 2 finds its assignment.
_CLAIM_ATTEMPTS = 2


@dataclass(frozen=True, slots=True)
class AssignmentView:
    """An assignment as its reviewer sees it."""

    assignment: Assignment
    item: Item
    criteria: list[Criterion]
    # ``None`` in a blind project. Decided here, not in the router, so no response shape can
    # leak the label by forgetting to drop it.
    model_label: str | None


def _view(db: Session, owned: Owned) -> AssignmentView:
    return AssignmentView(
        assignment=owned.assignment,
        item=owned.item,
        criteria=criteria_repo.list_ordered(db, owned.project.id),
        model_label=None if owned.project.blind_model_labels else owned.item.model_label,
    )


def _owned(db: Session, *, assignment_id: int, reviewer_id: int) -> Owned:
    """The caller's own assignment, or raise.

    Someone else's assignment is 404, exactly like one that does not exist, and so is the
    caller's own once they have left the project. A member who is no longer a reviewer gets 403.
    """
    owned = assignments_repo.get_owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id)
    if owned is None or owned.role is None:
        db.rollback()
        raise ApiError.not_found()
    if owned.role != "reviewer":
        db.rollback()
        raise ApiError.forbidden()
    return owned


def _claim_once(db: Session, *, project: Project, reviewer_id: int, now: datetime) -> int | None:
    """Steps 1 to 4 of section 3.5.1 in the current transaction (READ COMMITTED)."""
    assignments_repo.reclaim_expired(db, project_id=project.id, now=now)

    active = assignments_repo.active_id(db, project_id=project.id, reviewer_id=reviewer_id)
    if active is not None:
        return active

    def take(*, wait: bool) -> int | None:
        return assignments_repo.take_next(
            db,
            project_id=project.id,
            reviewer_id=reviewer_id,
            now=now,
            lease_expires_at=now + timedelta(minutes=project.lease_minutes),
            wait=wait,
        )

    # Skipping locked rows keeps claimers out of each other's way, but it also means "no row"
    # can be wrong: the last claimable item may merely be locked by a claimer that will leave a
    # slot free. So before answering "nothing to claim" the pick runs once more, waiting.
    return take(wait=False) or take(wait=True)


def claim(
    db: Session, *, project: Project, reviewer_id: int, now: datetime
) -> AssignmentView | None:
    """Hand the reviewer their next item, or ``None`` when nothing is claimable.

    Idempotent: a reviewer who already holds a claim in the project gets that one back.
    """
    if project.status != "active":
        raise ApiError.conflict(
            "project_not_active", "Items can only be claimed in an active project."
        )

    for attempt in range(1, _CLAIM_ATTEMPTS + 1):
        try:
            assignment_id = _claim_once(db, project=project, reviewer_id=reviewer_id, now=now)
            db.commit()
            break
        except IntegrityError as exc:
            # uq_assign_one_active or uq_assign_item_reviewer: the last line of defence.
            db.rollback()
            if attempt == _CLAIM_ATTEMPTS:
                raise ApiError.conflict(
                    "claim_conflict", "Another request claimed at the same time. Try again."
                ) from exc

    if assignment_id is None:
        return None
    return _view(db, _owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id))


def get_assignment(db: Session, *, assignment_id: int, reviewer_id: int) -> AssignmentView:
    """Readable in every status and after the lease has passed, so the draft is never lost."""
    return _view(db, _owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id))
