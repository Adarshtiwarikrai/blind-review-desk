"""SQL of the review queue (docs/SPEC.md section 3.5.1).

The statements that depend on a partial index spell their status values as literals: the planner
can only prove that a partial index applies when the query repeats the index predicate, and a
bind parameter (``status = $1``) proves nothing once the statement runs with a generic plan.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import and_, insert, select, text
from sqlalchemy.orm import Session

from app.models import Assignment, FinalScore, Item, Project, ProjectMember, Score

# Step 1. The expired rows are locked in id order before they change, so two claimers that
# reclaim at the same time queue on the first shared row instead of deadlocking on two of them.
# The one that waited re-checks the row under READ COMMITTED, finds it no longer 'claimed' and
# drops it: a slot is never freed twice.
_CLOSE_CLAIMS = """
    WITH lapsed AS (
        SELECT id FROM assignments
        WHERE project_id = :project_id AND status = 'claimed' AND {which}
        ORDER BY id
        FOR UPDATE
    ), closed AS (
        UPDATE assignments a SET status = 'expired'
        FROM lapsed WHERE a.id = lapsed.id
        RETURNING a.item_id
    )
    SELECT item_id, count(*) AS freed FROM closed GROUP BY item_id ORDER BY item_id
"""
_RECLAIM = text(_CLOSE_CLAIMS.format(which="lease_expires_at < :now"))
# The same, for claims that end although their lease still runs: the project was archived, or
# the reviewer is no longer one (see ``end_claims``).
_END_ALL = text(_CLOSE_CLAIMS.format(which="true"))
_END_OF_REVIEWER = text(_CLOSE_CLAIMS.format(which="reviewer_id = :reviewer_id"))
_FREE_SLOTS = text("UPDATE items SET slots_taken = slots_taken - :freed WHERE id = :item_id")

_ACTIVE = text(
    """
    SELECT id FROM assignments
    WHERE project_id = :project_id AND reviewer_id = :reviewer_id AND status = 'claimed'
    """
)

# Step 3: the best claimable item for the reviewer, locked. ``ix_items_claimable`` holds exactly
# the rows this can return, in this order, so the scan reads the index from its start and stops
# at the first row that passes. ``{kept_away_by}`` lists the statuses of the reviewer's own
# earlier assignments that keep an item away from them: always the live ones, and in the first
# passes also 'released', so an item they skipped is not the next one they get.
# Public because ``scripts/bench.py`` explains this very text.
CANDIDATE_SCAN = """
        SELECT i.id FROM items i
        WHERE i.project_id = :project_id AND i.status = 'open'
          AND i.slots_taken < i.reviews_needed
          AND NOT EXISTS (
              SELECT 1 FROM assignments a
              WHERE a.item_id = i.id AND a.reviewer_id = :reviewer_id
                AND a.status IN ({kept_away_by})
          )
        ORDER BY i.priority DESC, i.id
        LIMIT 1
        FOR UPDATE OF i {on_locked}"""
NOT_SKIPPED = "'claimed', 'submitted', 'released'"
INCLUDING_SKIPPED = "'claimed', 'submitted'"

# Steps 3 and 4 as one statement: pick and lock the best candidate, take a slot, insert the
# assignment. The row lock taken by ``picked`` is held until the transaction ends.
#
# ``previous`` is the reviewer's latest earlier assignment of the picked item. If that one
# ended without their doing (``expired``: the lease ran out), what they had saved on it is
# carried into the new assignment: a reviewer never loses a draft the API confirmed. A release
# is their own decision and discards the draft, as the web app tells them when they skip.
# A draft in which nothing is scored and nothing is written is not worth announcing.
_TAKE_NEXT = (
    "WITH picked AS ("
    + CANDIDATE_SCAN
    + """
    ), taken AS (
        UPDATE items SET slots_taken = slots_taken + 1
        FROM picked WHERE items.id = picked.id
        RETURNING items.id
    ), previous AS (
        SELECT p.status, p.draft, p.comment FROM assignments p, taken
        WHERE p.item_id = taken.id AND p.reviewer_id = :reviewer_id
        ORDER BY p.id DESC
        LIMIT 1
    ), left_behind AS (
        SELECT draft, comment FROM previous
        WHERE status = 'expired' AND (
            comment <> ''
            OR EXISTS (
                SELECT 1 FROM jsonb_each(draft) AS score
                WHERE score.value ->> 'value' IS NOT NULL
                   OR COALESCE(score.value ->> 'rationale', '') <> ''
            )
        )
    )
    INSERT INTO assignments
        (item_id, project_id, reviewer_id, status, claimed_at, lease_expires_at, skipped_before,
         draft, comment, draft_recovered)
    SELECT taken.id, :project_id, :reviewer_id, 'claimed'::assignment_status, :now,
           :lease_expires_at, {skipped_before},
           COALESCE(left_behind.draft, '{{}}'::jsonb), COALESCE(left_behind.comment, ''),
           left_behind.draft IS NOT NULL
    FROM taken LEFT JOIN left_behind ON true
    RETURNING id
"""
)
# An item nobody released cannot have been skipped; only the last pass has to look.
_SKIPPED_BEFORE = """EXISTS (
               SELECT 1 FROM assignments r
               WHERE r.item_id = taken.id AND r.reviewer_id = :reviewer_id
                 AND r.status = 'released')"""
_TAKE_FRESH_UNLOCKED = text(
    _TAKE_NEXT.format(kept_away_by=NOT_SKIPPED, on_locked="SKIP LOCKED", skipped_before="false")
)
_TAKE_FRESH_WAITING = text(
    _TAKE_NEXT.format(kept_away_by=NOT_SKIPPED, on_locked="", skipped_before="false")
)
_TAKE_ANY_WAITING = text(
    _TAKE_NEXT.format(kept_away_by=INCLUDING_SKIPPED, on_locked="", skipped_before=_SKIPPED_BEFORE)
)


def reclaim_expired(db: Session, *, project_id: int, now: datetime) -> None:
    """Mark the project's lapsed claims ``expired`` and give their slots back.

    The item rows are updated in id order, one statement each, so every transaction that frees
    slots takes these row locks in the same order.
    """
    freed = db.execute(_RECLAIM, {"project_id": project_id, "now": now}).all()
    for item_id, count in freed:
        db.execute(_FREE_SLOTS, {"item_id": item_id, "freed": count})


def end_claims(db: Session, *, project_id: int, reviewer_id: int | None = None) -> None:
    """End every open claim in the project, or only the one of ``reviewer_id``.

    They become ``expired`` and their slots return to the pool, exactly as when a lease runs
    out: the draft stays on the assignment and readable. The caller must not hold the project
    row lock (lock order: assignment, item, project), so this runs in a transaction of its own
    after the change that made the claims pointless has been committed.
    """
    if reviewer_id is None:
        freed = db.execute(_END_ALL, {"project_id": project_id}).all()
    else:
        freed = db.execute(
            _END_OF_REVIEWER, {"project_id": project_id, "reviewer_id": reviewer_id}
        ).all()
    for item_id, count in freed:
        db.execute(_FREE_SLOTS, {"item_id": item_id, "freed": count})


def free_slot(db: Session, *, item_id: int) -> None:
    """Give one slot of the item back to the pool."""
    db.execute(_FREE_SLOTS, {"item_id": item_id, "freed": 1})


def active_id(db: Session, *, project_id: int, reviewer_id: int) -> int | None:
    """The reviewer's claimed assignment in the project (uq_assign_one_active allows one)."""
    found: int | None = db.execute(
        _ACTIVE, {"project_id": project_id, "reviewer_id": reviewer_id}
    ).scalar_one_or_none()
    return found


def take_next(
    db: Session,
    *,
    project_id: int,
    reviewer_id: int,
    now: datetime,
    lease_expires_at: datetime,
    wait: bool,
    include_skipped: bool = False,
) -> int | None:
    """Claim the best claimable item for the reviewer; the id of the new assignment, or ``None``.

    Without ``wait`` rows locked by other claimers are skipped, so concurrent claimers take
    different rows instead of queueing. With ``wait`` the statement blocks on a locked candidate
    and re-checks it once the other transaction ends. Items the reviewer released before are
    candidates only with ``include_skipped`` (which always waits: it is the last resort).
    """
    if include_skipped:
        statement = _TAKE_ANY_WAITING
    else:
        statement = _TAKE_FRESH_WAITING if wait else _TAKE_FRESH_UNLOCKED
    found: int | None = db.execute(
        statement,
        {
            "project_id": project_id,
            "reviewer_id": reviewer_id,
            "now": now,
            "lease_expires_at": lease_expires_at,
        },
    ).scalar_one_or_none()
    return found


@dataclass(frozen=True, slots=True)
class Owned:
    """An assignment as its reviewer reaches it: with its item, its project and their role."""

    assignment: Assignment
    item: Item
    project: Project
    # ``None`` when the reviewer is no longer a member of the project.
    role: str | None


def get_owned(
    db: Session, *, assignment_id: int, reviewer_id: int, lock: bool = False
) -> Owned | None:
    """The assignment if it belongs to ``reviewer_id``, in one query.

    With ``lock`` the assignment row (and only that row) is locked until the transaction ends,
    so whoever changes the assignment decides on its current state. Reclaiming a lapsed lease
    takes the same lock: a submit and a reclaim of one assignment run one after the other.
    """
    statement = (
        select(Assignment, Item, Project, ProjectMember.role)
        .join(Item, Item.id == Assignment.item_id)
        .join(Project, Project.id == Assignment.project_id)
        .outerjoin(
            ProjectMember,
            and_(
                ProjectMember.project_id == Assignment.project_id,
                ProjectMember.user_id == Assignment.reviewer_id,
            ),
        )
        .where(Assignment.id == assignment_id, Assignment.reviewer_id == reviewer_id)
        # The queue changes rows with plain SQL; never answer from a copy the session holds.
        .execution_options(populate_existing=True)
    )
    if lock:
        statement = statement.with_for_update(of=Assignment)
    row = db.execute(statement).one_or_none()
    return None if row is None else Owned(row[0], row[1], row[2], row[3])


def lock_item(db: Session, item_id: int) -> Item:
    """Re-read the item under a row lock held until the transaction ends.

    Submits of the same item run one after the other from here, so exactly one of them sees the
    count reach ``reviews_needed`` and routes the item.
    """
    return db.execute(
        select(Item)
        .where(Item.id == item_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).scalar_one()


def add_scores(db: Session, rows: list[dict[str, Any]]) -> None:
    db.execute(insert(Score), rows)


def ratings_of(db: Session, *, item_id: int, criterion_ids: list[int]) -> list[tuple[int, int]]:
    """(criterion id, value) of every submitted score of the item.

    An index-only scan of ix_scores_agreement (criterion_id, item_id) INCLUDE (value, ...).
    """
    rows = db.execute(
        select(Score.criterion_id, Score.value)
        .where(Score.criterion_id.in_(criterion_ids), Score.item_id == item_id)
        .order_by(Score.criterion_id, Score.id)
    )
    return [(row[0], row[1]) for row in rows]


def add_final_scores(db: Session, rows: list[dict[str, Any]]) -> None:
    db.execute(insert(FinalScore), rows)


def bump_stats_version(db: Session, project_id: int) -> None:
    """Invalidate the project's cached agreement statistics (section 3.5.3).

    The project row is the last lock a submit takes, after its assignment and its item.
    """
    db.execute(
        text("UPDATE projects SET stats_version = stats_version + 1 WHERE id = :project_id"),
        {"project_id": project_id},
    )


@dataclass(frozen=True, slots=True)
class HistoryRow:
    id: int
    item_id: int
    external_id: str
    submitted_at: datetime


# ix_assign_history (reviewer_id, project_id, submitted_at DESC, id DESC) WHERE status =
# 'submitted' serves both the filter and the order, so a page costs the same at any depth.
_HISTORY = """
    SELECT a.id, a.item_id, i.external_id, a.submitted_at
    FROM assignments a JOIN items i ON i.id = a.item_id
    WHERE a.reviewer_id = :reviewer_id AND a.project_id = :project_id
      AND a.status = 'submitted' {after}
    ORDER BY a.submitted_at DESC, a.id DESC
    LIMIT :limit
"""
_HISTORY_FIRST = text(_HISTORY.format(after=""))
_HISTORY_NEXT = text(
    _HISTORY.format(after="AND (a.submitted_at, a.id) < (:before_time, :before_id)")
)


def list_submitted(
    db: Session,
    *,
    project_id: int,
    reviewer_id: int,
    before: tuple[datetime, int] | None,
    limit: int,
) -> list[HistoryRow]:
    """The reviewer's submitted assignments with their item, newest first, in one query."""
    parameters: dict[str, Any] = {
        "project_id": project_id,
        "reviewer_id": reviewer_id,
        "limit": limit,
    }
    if before is None:
        rows = db.execute(_HISTORY_FIRST, parameters)
    else:
        rows = db.execute(
            _HISTORY_NEXT, parameters | {"before_time": before[0], "before_id": before[1]}
        )
    return [
        HistoryRow(
            id=row.id,
            item_id=row.item_id,
            external_id=row.external_id,
            submitted_at=row.submitted_at,
        )
        for row in rows
    ]
