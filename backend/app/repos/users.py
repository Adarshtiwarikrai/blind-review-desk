from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import User


def get_by_email(db: Session, email: str, *, for_update: bool = False) -> User | None:
    """Look a user up by email; the column is citext, so the match ignores case."""
    statement = select(User).where(User.email == email)
    if for_update:
        statement = statement.with_for_update()
    return db.execute(statement).scalar_one_or_none()
