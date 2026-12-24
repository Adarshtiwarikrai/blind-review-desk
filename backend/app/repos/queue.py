"""Read-only counts for the reviewer's home screen.

Statuses are literals wherever a partial index is meant to serve the query (see
``app.repos.assignments``).
"""

from datetime import datetime

from sqlalchemy import text
from sqlalchemy.orm import Session

# An assignment that keeps the caller away from its item: submitted, or claimed with the lease
# still running. A lapsed claim does not: the next claim closes it and may hand the item back.
_HELD_BY_ME = """
    SELECT 1 FROM assignments mine
    WHERE mine.item_id = i.id AND mine.reviewer_id = :reviewer_id
      AND mine.status IN ('claimed', 'submitted')
      AND NOT (mine.status = 'claimed' AND mine.lease_expires_at < :now)
"""

# What a claim could hand out, counted without changing anything. Two disjoint sets: items with
# a free slot (the claimable index), and items that are full only on paper because a claim on
# them has lapsed (found from the few lapsed leases, through ix_assign_leases).
_LAPSED = """
    SELECT lapsed.item_id FROM assignments lapsed
    WHERE lapsed.project_id = :project_id AND lapsed.status = 'claimed'
      AND lapsed.lease_expires_at < :now
"""

_AVAILABLE = text(
    f"""
    SELECT count(*) FROM (
      SELECT i.id FROM items i
      WHERE i.project_id = :project_id AND i.status = 'open'
        AND i.slots_taken < i.reviews_needed
        AND NOT EXISTS ({_HELD_BY_ME})
      UNION ALL
      SELECT i.id FROM items i
      WHERE i.project_id = :project_id AND i.status = 'open'
        AND i.slots_taken >= i.reviews_needed
        AND i.id IN ({_LAPSED})
        AND NOT EXISTS ({_HELD_BY_ME})
    ) AS available
    """
)

# The part of the above the caller released before: a claim hands those out last. Counted from
# the caller's released assignments (ix_assign_released: a reviewer skips a few items, not
# thousands), not by asking the question of every available item.
_SKIPPED = text(
    f"""
    SELECT count(*) FROM items i
    WHERE i.project_id = :project_id AND i.status = 'open'
      AND i.id IN (SELECT released.item_id FROM assignments released
                   WHERE released.reviewer_id = :reviewer_id
                     AND released.project_id = :project_id AND released.status = 'released')
      AND (i.slots_taken < i.reviews_needed OR i.id IN ({_LAPSED}))
      AND NOT EXISTS ({_HELD_BY_ME})
    """
)

_SUBMITTED = text(
    """
    SELECT count(*) FROM assignments
    WHERE reviewer_id = :reviewer_id AND project_id = :project_id AND status = 'submitted'
    """
)

_ACTIVE = text(
    """
    SELECT id FROM assignments
    WHERE project_id = :project_id AND reviewer_id = :reviewer_id AND status = 'claimed'
      AND lease_expires_at >= :now
    """
)


def count_available(
    db: Session, *, project_id: int, reviewer_id: int, now: datetime
) -> tuple[int, int]:
    """(items a claim could hand the reviewer now, how many of those they skipped before)."""
    params = {"project_id": project_id, "reviewer_id": reviewer_id, "now": now}
    available: int = db.execute(_AVAILABLE, params).scalar_one()
    skipped: int = db.execute(_SKIPPED, params).scalar_one()
    return available, skipped


def count_submitted(db: Session, *, project_id: int, reviewer_id: int) -> int:
    """Through ix_assign_history, which holds only submitted assignments."""
    count: int = db.execute(
        _SUBMITTED, {"project_id": project_id, "reviewer_id": reviewer_id}
    ).scalar_one()
    return count


def active_assignment_id(
    db: Session, *, project_id: int, reviewer_id: int, now: datetime
) -> int | None:
    found: int | None = db.execute(
        _ACTIVE, {"project_id": project_id, "reviewer_id": reviewer_id, "now": now}
    ).scalar_one_or_none()
    return found
