from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Response

from app.deps import Clock, DbSession, PathId, Reviewer, SignedIn
from app.errors import error_responses
from app.models import Assignment
from app.pagination import Page, PageParams, page_params
from app.repos.assignments import HistoryRow
from app.schemas.assignments import AssignmentOut, DraftIn, ReviewSummary, SubmitIn
from app.schemas.criteria import CriterionOut
from app.services import assignments as assignments_service
from app.services.assignments import AssignmentView

project_router = APIRouter(prefix="/projects/{pid}/assignments", tags=["assignments"])
router = APIRouter(prefix="/assignments", tags=["assignments"])


def _seconds_remaining(assignment: Assignment, now: datetime) -> int:
    if assignment.status != "claimed":
        return 0
    # Rounded down: a client that trusts this never believes it has longer than it has.
    return max(0, int((assignment.lease_expires_at - now).total_seconds()))


def _to_out(view: AssignmentView, now: datetime) -> AssignmentOut:
    assignment, item = view.assignment, view.item
    return AssignmentOut.model_validate(
        {
            "id": assignment.id,
            "project_id": assignment.project_id,
            "status": assignment.status,
            "lease_expires_at": assignment.lease_expires_at,
            "lease_seconds_remaining": _seconds_remaining(assignment, now),
            "claimed_at": assignment.claimed_at,
            "submitted_at": assignment.submitted_at,
            "item": {
                "id": item.id,
                "external_id": item.external_id,
                "prompt": item.prompt,
                "response": item.response,
                "model_label": view.model_label,
                "metadata": item.metadata_,
            },
            "criteria": [
                CriterionOut.model_validate(criterion, from_attributes=True)
                for criterion in view.criteria
            ],
            "draft": {"scores": assignment.draft, "comment": assignment.comment},
            "skipped_before": assignment.skipped_before,
            "draft_recovered": assignment.draft_recovered,
        }
    )


@project_router.post(
    "/claim",
    response_model=AssignmentOut,
    summary="Claim the next item, or return the claim the caller already holds",
    responses={
        204: {"description": "Nothing is claimable by the caller right now"},
        **error_responses(401, 403, 404, 409, 422),
    },
)
def claim(access: Reviewer, db: DbSession, clock: Clock) -> AssignmentOut | Response:
    view = assignments_service.claim(
        db, project=access.project, reviewer_id=access.user.id, now=clock
    )
    return Response(status_code=204) if view is None else _to_out(view, clock)


def _to_summary(row: HistoryRow) -> ReviewSummary:
    return ReviewSummary.model_validate(
        {
            "id": row.id,
            "item": {"id": row.item_id, "external_id": row.external_id},
            "submitted_at": row.submitted_at,
        }
    )


@project_router.get(
    "/mine",
    response_model=Page[ReviewSummary],
    summary="The caller's submitted reviews in the project, newest first",
    responses=error_responses(400, 401, 403, 404, 422),
)
def list_mine(
    access: Reviewer, db: DbSession, page: Annotated[PageParams, Depends(page_params)]
) -> Page[ReviewSummary]:
    return assignments_service.list_mine(
        db, project_id=access.project.id, reviewer_id=access.user.id, page=page
    ).to_page(_to_summary)


@router.get(
    "/{aid}",
    response_model=AssignmentOut,
    summary="One of the caller's assignments with its item, the rubric and the draft",
    responses=error_responses(401, 403, 404, 422),
)
def get_assignment(aid: PathId, user: SignedIn, db: DbSession, clock: Clock) -> AssignmentOut:
    return _to_out(
        assignments_service.get_assignment(db, assignment_id=aid, reviewer_id=user.id), clock
    )


@router.put(
    "/{aid}/draft",
    response_model=AssignmentOut,
    summary="Save the draft (any subset of the criteria; it replaces the stored draft)",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def save_draft(
    aid: PathId, body: DraftIn, user: SignedIn, db: DbSession, clock: Clock
) -> AssignmentOut:
    return _to_out(
        assignments_service.save_draft(
            db, assignment_id=aid, reviewer_id=user.id, draft=body, now=clock
        ),
        clock,
    )


@router.post(
    "/{aid}/heartbeat",
    response_model=AssignmentOut,
    summary="Extend the lease to now + the project's lease_minutes",
    responses=error_responses(401, 403, 404, 409, 422),
)
def heartbeat(aid: PathId, user: SignedIn, db: DbSession, clock: Clock) -> AssignmentOut:
    return _to_out(
        assignments_service.heartbeat(db, assignment_id=aid, reviewer_id=user.id, now=clock),
        clock,
    )


@router.post(
    "/{aid}/release",
    status_code=204,
    summary="Give the item back to the queue",
    responses=error_responses(401, 403, 404, 409, 422),
)
def release(aid: PathId, user: SignedIn, db: DbSession, clock: Clock) -> None:
    assignments_service.release(db, assignment_id=aid, reviewer_id=user.id, now=clock)


@router.post(
    "/{aid}/submit",
    response_model=AssignmentOut,
    summary="Submit the finished review: a value for every criterion",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def submit(
    aid: PathId, body: SubmitIn, user: SignedIn, db: DbSession, clock: Clock
) -> AssignmentOut:
    return _to_out(
        assignments_service.submit(
            db, assignment_id=aid, reviewer_id=user.id, review=body, now=clock
        ),
        clock,
    )
