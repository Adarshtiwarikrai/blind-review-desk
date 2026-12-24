from dataclasses import asdict

from fastapi import APIRouter

from app.deps import Clock, DbSession, Reviewer
from app.errors import error_responses
from app.schemas.queue import QueueSummary
from app.services import queue as queue_service

router = APIRouter(prefix="/projects/{pid}/queue", tags=["queue"])


@router.get(
    "/summary",
    response_model=QueueSummary,
    summary="What is waiting for the caller: claimable items, their reviews, their open claim",
    responses=error_responses(401, 403, 404, 422),
)
def queue_summary(access: Reviewer, db: DbSession, clock: Clock) -> QueueSummary:
    return QueueSummary.model_validate(
        asdict(
            queue_service.summary(db, project=access.project, reviewer_id=access.user.id, now=clock)
        )
    )
