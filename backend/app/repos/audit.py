from typing import Any

from sqlalchemy.orm import Session

from app.models import AuditEvent


def record(
    db: Session,
    *,
    project_id: int | None,
    actor_id: int,
    action: str,
    entity: str,
    entity_id: int,
    data: dict[str, Any] | None = None,
) -> None:
    """Append an audit event to the current transaction, so it commits or rolls back with the
    change it describes."""
    db.add(
        AuditEvent(
            project_id=project_id,
            actor_id=actor_id,
            action=action,
            entity=entity,
            entity_id=entity_id,
            data=data or {},
        )
    )
