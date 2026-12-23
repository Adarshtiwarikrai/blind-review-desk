"""Sign-in, sessions and lockout (docs/SPEC.md section 3.4, conventions)."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app import security
from app.config import get_settings
from app.errors import ApiError
from app.models import ProjectMember, User
from app.repos import auth as auth_repo
from app.repos import members as members_repo
from app.repos import users as users_repo
from app.schemas.base import NUL

MAX_FAILED_LOGINS = 5
LOCKOUT = timedelta(minutes=15)
# The expiry slides on use, but a session row is rewritten at most this often, so reads stay
# read-only for almost every request.
SESSION_REFRESH_AFTER = timedelta(minutes=5)


@dataclass(frozen=True, slots=True)
class NewSession:
    user: User
    token: str
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class Authenticated:
    user: User
    # Set when this request slid the expiry, so the router can renew the cookie as well.
    renewed_until: datetime | None


def session_ttl() -> timedelta:
    return timedelta(days=get_settings().session_ttl_days)


def _invalid_credentials() -> ApiError:
    return ApiError(401, "invalid_credentials", "Wrong email or password.")


def start_session(db: Session, *, user: User, now: datetime) -> NewSession:
    """Create a session for ``user``. The caller commits."""
    token = security.new_session_token()
    expires_at = now + session_ttl()
    auth_repo.create_session(
        db,
        user_id=user.id,
        token_hash=security.token_digest(token),
        now=now,
        expires_at=expires_at,
    )
    return NewSession(user=user, token=token, expires_at=expires_at)


def login(db: Session, *, email: str, password: str, now: datetime) -> NewSession:
    """Check the password and open a session.

    The user row is locked for the whole attempt, so concurrent guesses against one account are
    counted one by one and cannot slip past the limit. While the account is locked even the
    correct password is refused, and the answer does not reveal whether it was correct.
    """
    # No stored email contains a NUL (PostgreSQL text cannot hold one), so such an email is
    # simply unknown. It must not reach the query: the driver would refuse it with an error.
    user = None if NUL in email else users_repo.get_by_email(db, email.strip(), for_update=True)
    if user is None:
        security.burn_verification(password)
        raise _invalid_credentials()

    if user.locked_until is not None and user.locked_until > now:
        db.rollback()
        raise ApiError(
            429, "account_locked", "Too many failed sign-ins. Try again in a few minutes."
        )

    if not security.verify_password(user.password_hash, password):
        user.failed_logins += 1
        if user.failed_logins >= MAX_FAILED_LOGINS:
            user.locked_until = now + LOCKOUT
            user.failed_logins = 0
        db.commit()
        raise _invalid_credentials()

    user.failed_logins = 0
    user.locked_until = None
    if security.needs_rehash(user.password_hash):
        user.password_hash = security.hash_password(password)
    auth_repo.delete_expired_sessions(db, user_id=user.id, now=now)
    session = start_session(db, user=user, now=now)
    db.commit()
    return session


def authenticate(db: Session, *, token: str, now: datetime) -> Authenticated:
    """Resolve a cookie token to its user, sliding the expiry. 401 when unknown or expired."""
    found = auth_repo.get_session_with_user(db, security.token_digest(token))
    if found is None:
        raise ApiError.unauthenticated()
    session, user = found
    if session.expires_at <= now:
        raise ApiError.unauthenticated()

    renewed_until: datetime | None = None
    if now - session.last_seen_at >= SESSION_REFRESH_AFTER:
        renewed_until = now + session_ttl()
        auth_repo.touch_session(db, session.id, last_seen_at=now, expires_at=renewed_until)
        db.commit()
    return Authenticated(user=user, renewed_until=renewed_until)


def logout(db: Session, *, token: str) -> None:
    auth_repo.delete_session(db, security.token_digest(token))
    db.commit()


def memberships(db: Session, *, user_id: int) -> list[ProjectMember]:
    return members_repo.memberships_of(db, user_id)
