"""The review queue: claiming an item, working on the assignment and submitting the review
(docs/SPEC.md sections 3.5.1 and 3.5.2).

Lock order, the same for every writer so that none can deadlock another: assignment rows, then
item rows, then the project row.

An archived project is read-only (SPEC 3.4, "Archived projects"): nothing is claimed, saved,
extended, released or submitted in it. Archiving ends the claims that are open at that moment.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError, ErrorDetail
from app.models import Assignment, Criterion, Item, Project
from app.pagination import PageParams, Slice, cut_page, decode_time_cursor, encode_time_cursor
from app.repos import assignments as assignments_repo
from app.repos import criteria as criteria_repo
from app.repos.assignments import HistoryRow, Owned
from app.schemas.assignments import DraftIn, SubmitIn
from app.services import disagreement
from app.services.disagreement import CriterionRatings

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


def _view(db: Session, owned: Owned, criteria: list[Criterion] | None = None) -> AssignmentView:
    return AssignmentView(
        assignment=owned.assignment,
        item=owned.item,
        criteria=criteria_repo.list_ordered(db, owned.project.id) if criteria is None else criteria,
        model_label=None if owned.project.blind_model_labels else owned.item.model_label,
    )


def _owned(db: Session, *, assignment_id: int, reviewer_id: int, lock: bool = False) -> Owned:
    """The caller's own assignment, or raise.

    Someone else's assignment is 404, exactly like one that does not exist, and so is the
    caller's own once they have left the project. A member who is no longer a reviewer gets 403.
    """
    owned = assignments_repo.get_owned(
        db, assignment_id=assignment_id, reviewer_id=reviewer_id, lock=lock
    )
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

    def take(*, wait: bool, include_skipped: bool = False) -> int | None:
        return assignments_repo.take_next(
            db,
            project_id=project.id,
            reviewer_id=reviewer_id,
            now=now,
            lease_expires_at=now + timedelta(minutes=project.lease_minutes),
            wait=wait,
            include_skipped=include_skipped,
        )

    # Skipping locked rows keeps claimers out of each other's way, but it also means "no row"
    # can be wrong: the last claimable item may merely be locked by a claimer that will leave a
    # slot free. So before giving up on fresh items the pick runs once more, waiting.
    #
    # Only then are the items the reviewer skipped earlier considered: "Skip" means "someone
    # else, or later", and later is when nothing else is left for them. That keeps the queue
    # from dead-ending on a skipped item, for a single reviewer and for the last open items.
    return take(wait=False) or take(wait=True) or take(wait=True, include_skipped=True)


def _not_active() -> ApiError:
    return ApiError.conflict(
        "project_not_active", "Items can only be claimed in an active project."
    )


def claim(
    db: Session, *, project: Project, reviewer_id: int, now: datetime
) -> AssignmentView | None:
    """Hand the reviewer their next item, or ``None`` when nothing is claimable.

    Idempotent: a reviewer who already holds a claim in the project gets that one back.
    """
    if project.status != "active":
        raise _not_active()

    for attempt in range(1, _CLAIM_ATTEMPTS + 1):
        try:
            assignment_id = _claim_once(db, project=project, reviewer_id=reviewer_id, now=now)
            # The answer is read before the commit, so the whole request is one transaction
            # that ends in COMMIT. Reading it afterwards would open a second transaction that
            # ends in ROLLBACK, and the driver forgets its prepared statements on every
            # ROLLBACK: each later statement on the connection would be parsed and planned
            # again (measured with scripts/bench.py, see docs/backend.md).
            owned = (
                None
                if assignment_id is None
                else _owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id)
            )
            # The project may have been archived since this request read it. Inserting the
            # assignment waited for the archiving transaction (the foreign key takes a share
            # lock on the project row, archiving an exclusive one), and ``_owned`` has just
            # read the row again: a claim never outlives the moment the project is archived.
            if owned is not None and owned.project.status != "active":
                db.rollback()
                raise _not_active()
            view = None if owned is None else _view(db, owned)
            db.commit()
            break
        except IntegrityError as exc:
            # uq_assign_one_active or uq_assign_item_reviewer: the last line of defence.
            db.rollback()
            if attempt == _CLAIM_ATTEMPTS:
                raise ApiError.conflict(
                    "claim_conflict", "Another request claimed at the same time. Try again."
                ) from exc
    return view


def get_assignment(db: Session, *, assignment_id: int, reviewer_id: int) -> AssignmentView:
    """Readable in every status and after the lease has passed, so the draft is never lost."""
    return _view(db, _owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id))


def _open(db: Session, *, assignment_id: int, reviewer_id: int, now: datetime) -> Owned:
    """The caller's assignment, locked, if it can still be worked on; otherwise 409.

    Checked in this order: the project is archived (``project_archived``), the lease has passed
    (``lease_expired``), the assignment is closed (``assignment_closed``).

    A lease that has passed is final even while the row still says 'claimed' (nobody has claimed
    in the project since): the slot may be handed to someone else at any moment, so nothing
    brings the lease back, not even a heartbeat.
    """
    owned = _owned(db, assignment_id=assignment_id, reviewer_id=reviewer_id, lock=True)
    assignment = owned.assignment
    if owned.project.status == "archived":
        # Said before anything about the lease: archiving ended the claim, and "claim again"
        # would be the wrong advice.
        db.rollback()
        raise ApiError.conflict(
            "project_archived",
            "This project is archived. Reviews in it can no longer be changed or submitted.",
        )
    lapsed = assignment.status == "claimed" and assignment.lease_expires_at < now
    if assignment.status == "expired" or lapsed:
        db.rollback()
        raise ApiError.conflict(
            "lease_expired", "The lease on this item has expired. Claim again to continue."
        )
    if assignment.status != "claimed":
        db.rollback()
        raise ApiError.conflict("assignment_closed", "This assignment is already closed.")
    return owned


def _off_scale(criterion: Criterion) -> str:
    return f"must be a whole number from {criterion.scale_min} to {criterion.scale_max}"


def _draft_problems(draft: DraftIn, criteria: list[Criterion]) -> list[ErrorDetail]:
    by_ref = {str(criterion.id): criterion for criterion in criteria}
    problems = []
    for ref, score in draft.scores.items():
        criterion = by_ref.get(ref)
        if criterion is None:
            problems.append(ErrorDetail(field=f"scores.{ref}", issue="no such criterion"))
        elif score.value is not None and not (
            criterion.scale_min <= score.value <= criterion.scale_max
        ):
            problems.append(ErrorDetail(field=f"scores.{ref}.value", issue=_off_scale(criterion)))
    return problems


def save_draft(
    db: Session, *, assignment_id: int, reviewer_id: int, draft: DraftIn, now: datetime
) -> AssignmentView:
    """Replace the stored draft. Saving does not extend the lease; the heartbeat does."""
    owned = _open(db, assignment_id=assignment_id, reviewer_id=reviewer_id, now=now)
    criteria = criteria_repo.list_ordered(db, owned.project.id)
    problems = _draft_problems(draft, criteria)
    if problems:
        db.rollback()
        raise ApiError.validation(problems)

    owned.assignment.draft = {ref: score.model_dump() for ref, score in draft.scores.items()}
    owned.assignment.comment = draft.comment
    db.commit()
    return _view(db, owned, criteria)


def heartbeat(
    db: Session, *, assignment_id: int, reviewer_id: int, now: datetime
) -> AssignmentView:
    """Move the lease to now + the project's lease length. Nothing else changes."""
    owned = _open(db, assignment_id=assignment_id, reviewer_id=reviewer_id, now=now)
    owned.assignment.lease_expires_at = now + timedelta(minutes=owned.project.lease_minutes)
    view = _view(db, owned)
    db.commit()
    return view


def release(db: Session, *, assignment_id: int, reviewer_id: int, now: datetime) -> None:
    """Give the item back: the assignment is closed and its slot returns to the pool.

    The assignment row is locked before the item row, the order every other writer uses.
    """
    owned = _open(db, assignment_id=assignment_id, reviewer_id=reviewer_id, now=now)
    owned.assignment.status = "released"
    db.flush()
    assignments_repo.free_slot(db, item_id=owned.item.id)
    db.commit()


def _submit_problems(review: SubmitIn, criteria: list[Criterion]) -> list[ErrorDetail]:
    """One entry per problem, in rubric order, then keys that name no criterion."""
    problems = []
    for criterion in criteria:
        ref = str(criterion.id)
        score = review.scores.get(ref)
        if score is None:
            problems.append(ErrorDetail(field=f"scores.{ref}.value", issue="is required"))
            continue
        if not criterion.scale_min <= score.value <= criterion.scale_max:
            problems.append(ErrorDetail(field=f"scores.{ref}.value", issue=_off_scale(criterion)))
        if criterion.rationale_required and not score.rationale:
            problems.append(ErrorDetail(field=f"scores.{ref}.rationale", issue="is required"))
    known = {str(criterion.id) for criterion in criteria}
    problems += [
        ErrorDetail(field=f"scores.{ref}", issue="no such criterion")
        for ref in review.scores
        if ref not in known
    ]
    return problems


def _route(
    db: Session, *, item: Item, project: Project, criteria: list[Criterion], now: datetime
) -> None:
    """The item has every review it needs: compute its disagreement and send it on."""
    values: dict[int, list[int]] = {criterion.id: [] for criterion in criteria}
    for criterion_id, value in assignments_repo.ratings_of(
        db, item_id=item.id, criterion_ids=list(values)
    ):
        values[criterion_id].append(value)

    outcome = disagreement.evaluate(
        [
            CriterionRatings(
                criterion_id=criterion.id,
                kind=criterion.kind,
                scale_min=criterion.scale_min,
                scale_max=criterion.scale_max,
                weight=criterion.weight,
                values=values[criterion.id],
            )
            for criterion in criteria
        ],
        threshold=project.adjudication_threshold,
    )
    item.disagreement = outcome.disagreement
    item.status = outcome.status
    if outcome.status == "resolved":
        assignments_repo.add_final_scores(
            db,
            [
                {
                    "item_id": item.id,
                    "criterion_id": criterion_id,
                    "value": value,
                    "source": "consensus",
                    "decided_at": now,
                }
                for criterion_id, value in outcome.consensus.items()
            ],
        )


def submit(
    db: Session, *, assignment_id: int, reviewer_id: int, review: SubmitIn, now: datetime
) -> AssignmentView:
    """Validate and store a finished review, and route the item when it was the last one.

    One transaction. The assignment row is locked first, so a second submit of the same
    assignment waits and then finds it closed; the item row is locked next, so the submits of
    one item are counted one by one.
    """
    owned = _open(db, assignment_id=assignment_id, reviewer_id=reviewer_id, now=now)
    criteria = criteria_repo.list_ordered(db, owned.project.id)
    problems = _submit_problems(review, criteria)
    if problems:
        db.rollback()
        raise ApiError.validation(problems)

    assignment = owned.assignment
    scores = {
        str(criterion.id): {
            "value": review.scores[str(criterion.id)].value,
            "rationale": review.scores[str(criterion.id)].rationale,
        }
        for criterion in criteria
    }
    item = assignments_repo.lock_item(db, assignment.item_id)
    assignments_repo.add_scores(
        db,
        [
            {
                "assignment_id": assignment.id,
                "item_id": item.id,
                "criterion_id": criterion.id,
                "reviewer_id": reviewer_id,
                **scores[str(criterion.id)],
            }
            for criterion in criteria
        ],
    )
    assignment.status = "submitted"
    assignment.submitted_at = now
    assignment.duration_seconds = int((now - assignment.claimed_at).total_seconds())
    # The submitted scores stay readable on the assignment in the shape of a draft.
    assignment.draft = scores
    assignment.comment = review.comment

    item.submitted_count += 1
    if item.submitted_count == item.reviews_needed:
        _route(db, item=item, project=owned.project, criteria=criteria, now=now)
    db.flush()
    assignments_repo.bump_stats_version(db, owned.project.id)
    db.commit()
    return _view(db, owned, criteria)


def list_mine(
    db: Session, *, project_id: int, reviewer_id: int, page: PageParams
) -> Slice[HistoryRow]:
    """The caller's submitted reviews in the project, newest first."""
    rows = assignments_repo.list_submitted(
        db,
        project_id=project_id,
        reviewer_id=reviewer_id,
        before=decode_time_cursor(page.cursor),
        limit=page.limit + 1,
    )
    return cut_page(rows, page.limit, lambda row: encode_time_cursor(row.submitted_at, row.id))
