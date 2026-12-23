from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.models import User


def get(db: Session, user_id: int, *, for_update: bool = False) -> User | None:
    return db.get(User, user_id, with_for_update=for_update)


def get_by_email(db: Session, email: str, *, for_update: bool = False) -> User | None:
    """Look a user up by email; the column is citext, so the match ignores case."""
    statement = select(User).where(User.email == email)
    if for_update:
        statement = statement.with_for_update()
    return db.execute(statement).scalar_one_or_none()


def add(db: Session, user: User) -> User:
    db.add(user)
    db.flush()
    return user


def list_page(db: Session, *, prefix: str | None, after_id: int | None, limit: int) -> list[User]:
    """Users in id order whose email or display name starts with ``prefix`` (case-insensitive)."""
    statement = select(User).order_by(User.id).limit(limit)
    if prefix:
        statement = statement.where(
            or_(
                User.email.startswith(prefix, autoescape=True),
                func.lower(User.display_name).startswith(prefix.lower(), autoescape=True),
            )
        )
    if after_id is not None:
        statement = statement.where(User.id > after_id)
    return list(db.execute(statement).scalars())
