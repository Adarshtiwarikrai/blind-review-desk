from datetime import datetime

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app.models import User, UserSession


def create_session(
    db: Session, *, user_id: int, token_hash: bytes, now: datetime, expires_at: datetime
) -> UserSession:
    session = UserSession(
        user_id=user_id,
        token_hash=token_hash,
        created_at=now,
        last_seen_at=now,
        expires_at=expires_at,
    )
    db.add(session)
    db.flush()
    return session


def get_session_with_user(db: Session, token_hash: bytes) -> tuple[UserSession, User] | None:
    row = db.execute(
        select(UserSession, User)
        .join(User, User.id == UserSession.user_id)
        .where(UserSession.token_hash == token_hash)
    ).one_or_none()
    return None if row is None else (row[0], row[1])


def touch_session(
    db: Session, session_id: int, *, last_seen_at: datetime, expires_at: datetime
) -> None:
    db.execute(
        update(UserSession)
        .where(UserSession.id == session_id)
        .values(last_seen_at=last_seen_at, expires_at=expires_at)
    )


def delete_session(db: Session, token_hash: bytes) -> None:
    db.execute(delete(UserSession).where(UserSession.token_hash == token_hash))


def delete_expired_sessions(db: Session, *, user_id: int, now: datetime) -> None:
    db.execute(
        delete(UserSession).where(UserSession.user_id == user_id, UserSession.expires_at <= now)
    )


def delete_sessions_of(db: Session, user_id: int) -> None:
    db.execute(delete(UserSession).where(UserSession.user_id == user_id))
