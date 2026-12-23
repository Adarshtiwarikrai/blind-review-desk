"""Runtime configuration and the injectable clock."""

from datetime import UTC, datetime
from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Read from environment variables; the defaults match docker-compose.yml seen from the host."""

    model_config = SettingsConfigDict(extra="ignore")

    database_url: str = "postgresql+psycopg://kappa:kappa@localhost:54329/kappa"
    test_database_url: str = "postgresql+psycopg://kappa:kappa@localhost:54329/kappa_test"
    session_ttl_days: int = 7
    # Set to true behind HTTPS; the local stack serves plain HTTP, where a Secure cookie is dropped.
    session_cookie_secure: bool = False
    seed_on_start: bool = False
    # Password of every demo account the seed creates. Demo data only: real accounts are created
    # by an admin through the API with their own passwords.
    seed_password: str = "kappa-desk-demo"


@lru_cache
def get_settings() -> Settings:
    return Settings()


def now() -> datetime:
    """Current UTC time.

    Use it as a FastAPI dependency (``Depends(now)``) wherever business rules read the clock, so
    tests can override it instead of sleeping (lease expiry, lockout, session expiry).
    """
    return datetime.now(UTC)
