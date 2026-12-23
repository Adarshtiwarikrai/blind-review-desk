"""Shared fixtures.

Tests run against the real ``kappa_test`` PostgreSQL database (never SQLite, never a mocked
database). Each test gets a session bound to one connection inside an outer transaction that is
rolled back afterwards, so tests cannot see each other's rows even when the code under test
commits.
"""

import itertools
import os
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx2 import Response
from sqlalchemy import Connection, Engine, create_engine, event
from sqlalchemy.orm import Session

from app.config import get_settings

# Point the application at the test database before anything builds an engine, so no test can
# reach the development database by accident.
os.environ["DATABASE_URL"] = get_settings().test_database_url
get_settings.cache_clear()

from app.config import now  # noqa: E402
from app.db import get_db  # noqa: E402
from app.deps import CSRF_HEADER, CSRF_HEADER_VALUE, SESSION_COOKIE  # noqa: E402
from app.main import create_app  # noqa: E402
from app.models import Criterion, ImportBatch, Item, Project, ProjectMember, User  # noqa: E402
from app.security import hash_password  # noqa: E402
from app.services import auth as auth_service  # noqa: E402

PASSWORD = "correct-horse-battery"
CSRF = {CSRF_HEADER: CSRF_HEADER_VALUE}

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


def error_code(response: Response) -> str:
    """The ``error.code`` of an error envelope."""
    return str(response.json()["error"]["code"])


class FakeClock:
    """Stands in for ``app.config.now`` so tests move time instead of sleeping."""

    def __init__(self) -> None:
        self.value = datetime.now(UTC)

    def __call__(self) -> datetime:
        return self.value

    def advance(self, **delta: float) -> None:
        self.value += timedelta(**delta)


@pytest.fixture
def clock(app: FastAPI) -> FakeClock:
    fake = FakeClock()
    app.dependency_overrides[now] = fake
    return fake


@pytest.fixture
def api(app: FastAPI) -> Iterator[TestClient]:
    """A signed-out client that sends the CSRF header, like the web app does."""
    with TestClient(app, raise_server_exceptions=False, headers=CSRF) as test_client:
        yield test_client


@lru_cache
def _password_hash(password: str) -> str:
    # argon2 is slow on purpose; hash each distinct test password once per run.
    return hash_password(password)


UserFactory = Callable[..., User]


@pytest.fixture
def make_user(db: Session) -> UserFactory:
    numbers = itertools.count(1)

    def factory(
        *,
        email: str | None = None,
        display_name: str | None = None,
        is_admin: bool = False,
        password: str = PASSWORD,
    ) -> User:
        number = next(numbers)
        user = User(
            email=email or f"user{number}@example.test",
            display_name=display_name or f"User {number}",
            password_hash=_password_hash(password),
            is_admin=is_admin,
        )
        db.add(user)
        db.commit()
        return user

    return factory


ClientFactory = Callable[[User], TestClient]


@pytest.fixture
def as_user(app: FastAPI, db: Session, clock: FakeClock) -> Iterator[ClientFactory]:
    """Build a client signed in as the given user (session created directly, no password hash)."""
    clients: list[TestClient] = []

    def factory(user: User) -> TestClient:
        session = auth_service.start_session(db, user=user, now=clock())
        db.commit()
        test_client = TestClient(app, raise_server_exceptions=False, headers=CSRF)
        test_client.cookies.set(SESSION_COOKIE, session.token)
        clients.append(test_client)
        return test_client

    yield factory
    for test_client in clients:
        test_client.close()


ProjectFactory = Callable[..., Project]


@pytest.fixture
def make_project(db: Session) -> ProjectFactory:
    """Insert a project directly, with ``owner`` as its owner and optional other members."""
    numbers = itertools.count(1)

    def factory(
        owner: User,
        *,
        name: str | None = None,
        status: str = "draft",
        reviewers: tuple[User, ...] = (),
        adjudicators: tuple[User, ...] = (),
        **settings: object,
    ) -> Project:
        project = Project(
            name=name or f"Project {next(numbers)}", status=status, created_by=owner.id, **settings
        )
        db.add(project)
        db.flush()
        members = [(owner, "owner")]
        members += [(user, "reviewer") for user in reviewers]
        members += [(user, "adjudicator") for user in adjudicators]
        db.add_all(
            ProjectMember(project_id=project.id, user_id=user.id, role=role)
            for user, role in members
        )
        db.commit()
        return project

    return factory


def add_criterion(
    db: Session, project: Project, *, position: int = 1, **fields: object
) -> Criterion:
    values: dict[str, object] = {
        "key": f"criterion_{position}",
        "title": f"Criterion {position}",
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        "labels": [],
    }
    criterion = Criterion(project_id=project.id, position=position, **(values | fields))
    db.add(criterion)
    db.commit()
    return criterion


def add_items(
    db: Session, project: Project, uploader: User, count: int, **fields: object
) -> list[Item]:
    """Insert ``count`` items in one batch, as an import would."""
    batch = ImportBatch(
        project_id=project.id,
        uploaded_by=uploader.id,
        filename="items.jsonl",
        total_lines=count,
        accepted=count,
        rejected=0,
    )
    db.add(batch)
    db.flush()
    start = db.query(Item).filter(Item.project_id == project.id).count()
    values: dict[str, object] = {
        "prompt": "Summarise the article.",
        "response": "A summary.",
        "model_label": "model-a",
        "reviews_needed": project.reviews_per_item,
    }
    items = [
        Item(
            project_id=project.id,
            batch_id=batch.id,
            external_id=f"item-{start + index:05d}",
            **(values | fields),
        )
        for index in range(count)
    ]
    db.add_all(items)
    db.commit()
    return items


class QueryCounter:
    """Counts the SQL statements the code under test sends while it is active."""

    def __init__(self) -> None:
        self.statements: list[str] = []

    def record(self, _conn: object, _cursor: object, statement: str, *_: object) -> None:
        # SAVEPOINT bookkeeping comes from the test transaction, not from the application.
        if not statement.startswith(("SAVEPOINT", "RELEASE", "ROLLBACK")):
            self.statements.append(statement)

    def reset(self) -> None:
        self.statements.clear()

    @property
    def count(self) -> int:
        return len(self.statements)


@pytest.fixture
def queries(db: Session) -> Iterator[QueryCounter]:
    counter = QueryCounter()
    connection = db.connection()
    assert isinstance(connection, Connection)
    event.listen(connection, "before_cursor_execute", counter.record)
    yield counter
    event.remove(connection, "before_cursor_execute", counter.record)
