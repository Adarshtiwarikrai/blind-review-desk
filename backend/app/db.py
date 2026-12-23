"""Engine and session factory (SQLAlchemy 2, sync, psycopg 3)."""

from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings


@lru_cache
def get_engine() -> Engine:
    return create_engine(get_settings().database_url, pool_pre_ping=True)


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """Request-scoped session. Services own commit and rollback; this only closes."""
    session = get_sessionmaker()()
    try:
        yield session
    finally:
        session.close()


def ping(session: Session) -> None:
    """Raise ``SQLAlchemyError`` when the database cannot answer a trivial query."""
    session.execute(text("SELECT 1"))
