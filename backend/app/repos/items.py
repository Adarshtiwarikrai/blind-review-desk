from typing import Any

from sqlalchemy import insert, select
from sqlalchemy.orm import Session

from app.models import Item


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
