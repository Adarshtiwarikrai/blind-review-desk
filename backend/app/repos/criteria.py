from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Criterion


def count(db: Session, project_id: int) -> int:
    return db.execute(
        select(func.count()).select_from(Criterion).where(Criterion.project_id == project_id)
    ).scalar_one()
