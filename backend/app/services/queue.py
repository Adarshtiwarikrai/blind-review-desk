"""The reviewer's view of the queue."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.orm import Session

from app.models import Project
from app.repos import queue as queue_repo


@dataclass(frozen=True, slots=True)
class Summary:
    available_to_me: int
    skipped_by_me: int
    submitted_by_me: int
    active_assignment_id: int | None


def summary(db: Session, *, project: Project, reviewer_id: int, now: datetime) -> Summary:
    """Counts that agree with what a claim would do, without doing it.

    A claim first closes lapsed leases; this only reads, so it looks through them instead: a
    lapsed claim neither blocks its item nor counts as the caller's active assignment. Outside
    an active project nothing can be claimed, so nothing is available.
    """
    available, skipped = (
        queue_repo.count_available(db, project_id=project.id, reviewer_id=reviewer_id, now=now)
        if project.status == "active"
        else (0, 0)
    )
    return Summary(
        available_to_me=available,
        skipped_by_me=skipped,
        submitted_by_me=queue_repo.count_submitted(
            db, project_id=project.id, reviewer_id=reviewer_id
        ),
        active_assignment_id=queue_repo.active_assignment_id(
            db, project_id=project.id, reviewer_id=reviewer_id, now=now
        ),
    )
