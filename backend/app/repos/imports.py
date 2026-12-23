from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ImportBatch, User


def add_batch(db: Session, batch: ImportBatch) -> ImportBatch:
    db.add(batch)
    db.flush()
    return batch


def list_page(
    db: Session, *, project_id: int, before_id: int | None, limit: int
) -> list[tuple[ImportBatch, User]]:
    """Batches with their uploader in one joined query, newest first."""
    statement = (
        select(ImportBatch, User)
        .join(User, User.id == ImportBatch.uploaded_by)
        .where(ImportBatch.project_id == project_id)
        .order_by(ImportBatch.id.desc())
        .limit(limit)
    )
    if before_id is not None:
        statement = statement.where(ImportBatch.id < before_id)
    return [(row[0], row[1]) for row in db.execute(statement)]
