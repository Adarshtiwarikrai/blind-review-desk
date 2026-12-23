"""Small runtime pieces: clock, settings, session dependency, CLI entry points."""

import json
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import Engine, text

from app import export_openapi, seed
from app.config import Settings, get_settings, now
from app.db import get_db


def test_now_is_timezone_aware_utc() -> None:
    value = now()

    assert value.tzinfo is UTC
    assert abs(datetime.now(UTC) - value) < timedelta(seconds=5)


def test_settings_read_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SESSION_TTL_DAYS", "3")
    monkeypatch.setenv("SEED_ON_START", "1")

    settings = Settings()

    assert settings.session_ttl_days == 3
    assert settings.seed_on_start is True


def test_application_database_is_the_test_database() -> None:
    assert get_settings().database_url == get_settings().test_database_url


@pytest.mark.usefixtures("engine")
def test_get_db_yields_a_working_session_and_closes_it() -> None:
    dependency = get_db()
    session = next(dependency)

    assert session.execute(text("SELECT current_database()")).scalar_one() == "kappa_test"

    with pytest.raises(StopIteration):
        next(dependency)


def test_migrations_have_been_applied(engine: Engine) -> None:
    with engine.connect() as connection:
        version = connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one()

    assert version


def test_seed_stub_exits_cleanly() -> None:
    assert seed.main(["--if-empty"]) == 0
    assert seed.main(["--reset"]) == 0


def test_export_openapi_prints_the_schema(capsys: pytest.CaptureFixture[str]) -> None:
    assert export_openapi.main() == 0

    document = json.loads(capsys.readouterr().out)
    assert document["info"]["title"] == "kappa-desk API"
    assert "/api/v1/healthz" in document["paths"]
