from typing import Any

from sqlalchemy import delete, func, insert, select
from sqlalchemy.orm import Session

from app.models import Criterion


def count(db: Session, project_id: int) -> int:
    return db.execute(
        select(func.count()).select_from(Criterion).where(Criterion.project_id == project_id)
    ).scalar_one()


def list_ordered(db: Session, project_id: int) -> list[Criterion]:
    return list(
        db.execute(
            select(Criterion).where(Criterion.project_id == project_id).order_by(Criterion.position)
        ).scalars()
    )


def get(db: Session, *, project_id: int, criterion_id: int) -> Criterion | None:
    return db.execute(
        select(Criterion).where(Criterion.id == criterion_id, Criterion.project_id == project_id)
    ).scalar_one_or_none()


def replace_all(db: Session, project_id: int, rows: list[dict[str, Any]]) -> None:
    """Delete the project's criteria and insert ``rows`` in their place.

    The delete runs as its own statement first, so the new rows cannot collide with the old ones
    on the (project_id, key) and (project_id, position) unique constraints.
    """
    db.execute(delete(Criterion).where(Criterion.project_id == project_id))
    if rows:
        db.execute(insert(Criterion), [{"project_id": project_id, **row} for row in rows])
