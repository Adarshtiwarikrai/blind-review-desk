"""Shared fixtures.

Tests run against the real ``kappa_test`` PostgreSQL database (never SQLite, never a mocked
database). Each test gets a session bound to one connection inside an outer transaction that is
rolled back afterwards, so tests cannot see each other's rows even when the code under test
commits.
"""

import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session

from app.config import get_settings

# Point the application at the test database before anything builds an engine, so no test can
# reach the development database by accident.
os.environ["DATABASE_URL"] = get_settings().test_database_url
get_settings.cache_clear()

from app.db import get_db  # noqa: E402
from app.main import create_app  # noqa: E402

BACKEND_ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="session")
def alembic_config() -> Config:
    config = Config(str(BACKEND_ROOT / "alembic.ini"))
    config.attributes["url"] = get_settings().test_database_url
    config.attributes["skip_logging_config"] = True
    return config


@pytest.fixture(scope="session")
def engine(alembic_config: Config) -> Iterator[Engine]:
    command.upgrade(alembic_config, "head")

    engine = create_engine(get_settings().test_database_url)
    yield engine
    engine.dispose()


@pytest.fixture
def db(engine: Engine) -> Iterator[Session]:
    with engine.connect() as connection:
        transaction = connection.begin()
        session = Session(
            bind=connection,
            join_transaction_mode="create_savepoint",
            expire_on_commit=False,
        )
        try:
            yield session
        finally:
            session.close()
            transaction.rollback()


@pytest.fixture
def app(db: Session) -> FastAPI:
    application = create_app()
    application.dependency_overrides[get_db] = lambda: db
    return application


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    # Server errors are returned as responses so tests can assert on the 500 envelope.
    with TestClient(app, raise_server_exceptions=False) as test_client:
        yield test_client
