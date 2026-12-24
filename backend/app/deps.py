"""Shared FastAPI dependencies: database session, clock, CSRF check and the signed-in user."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

from fastapi import Depends, Path, Request, Response
from sqlalchemy.orm import Session

from app.config import get_settings, now
from app.db import get_db
from app.errors import ApiError
from app.models import Project
from app.services import access as access_service
from app.services import auth as auth_service

ProjectRole = Literal["owner", "reviewer", "adjudicator"]

SESSION_COOKIE = "kd_session"
CSRF_HEADER = "X-Requested-With"
CSRF_HEADER_VALUE = "kappa-desk"
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# A real token is 43 characters; anything much longer is not ours and is not worth hashing.
_MAX_TOKEN_LENGTH = 128

DbSession = Annotated[Session, Depends(get_db)]
# Ids in paths must fit a PostgreSQL bigint; anything else is a 422, not a database error.
PathId = Annotated[int, Path(ge=1, le=2**63 - 1)]
Clock = Annotated[datetime, Depends(now)]


@dataclass(frozen=True, slots=True)
class CurrentUser:
    id: int
    email: str
    display_name: str
    is_admin: bool


def require_csrf_header(request: Request) -> None:
    """Reject state-changing requests that lack the custom header.

    A browser cannot add a custom header to a cross-site form post or a simple cross-origin
    request, so together with the ``SameSite=Lax`` cookie this closes cross-site request forgery.
    """
    if (
        request.method not in _SAFE_METHODS
        and request.headers.get(CSRF_HEADER) != CSRF_HEADER_VALUE
    ):
        raise ApiError.forbidden(
            "csrf_header_missing", f"Send the header {CSRF_HEADER}: {CSRF_HEADER_VALUE}."
        )


def set_session_cookie(
    response: Response, token: str, *, expires_at: datetime, now: datetime
) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int((expires_at - now).total_seconds()),
        httponly=True,
        samesite="lax",
        secure=get_settings().session_cookie_secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        SESSION_COOKIE,
        httponly=True,
        samesite="lax",
        secure=get_settings().session_cookie_secure,
        path="/",
    )


def session_token(request: Request) -> str:
    """The token from the ``kd_session`` cookie, or 401."""
    token = request.cookies.get(SESSION_COOKIE)
    if not token or len(token) > _MAX_TOKEN_LENGTH:
        raise ApiError.unauthenticated()
    return token


def current_user(request: Request, response: Response, db: DbSession, clock: Clock) -> CurrentUser:
    """Resolve the caller from the ``kd_session`` cookie, sliding the 7-day expiry."""
    token = session_token(request)
    authenticated = auth_service.authenticate(db, token=token, now=clock)
    if authenticated.renewed_until is not None:
        set_session_cookie(response, token, expires_at=authenticated.renewed_until, now=clock)
    user = authenticated.user
    return CurrentUser(
        id=user.id, email=user.email, display_name=user.display_name, is_admin=user.is_admin
    )


SignedIn = Annotated[CurrentUser, Depends(current_user)]


def require_admin(user: SignedIn) -> CurrentUser:
    if not user.is_admin:
        raise ApiError.forbidden()
    return user


Admin = Annotated[CurrentUser, Depends(require_admin)]


@dataclass(frozen=True, slots=True)
class ProjectAccess:
    """The outcome of a project permission check: who, on which project, in which role."""

    user: CurrentUser
    project: Project
    # ``None`` for an admin who is not a member of the project.
    role: str | None


def require_project_role(*roles: ProjectRole) -> Callable[..., ProjectAccess]:
    """Build a dependency that admits members of project ``pid`` holding one of ``roles``.

    No roles means any member. Non-members get 404 ``not_found`` rather than 403, so the API does
    not leak which projects exist. Admins pass every read, and writes only where owners may write
    (see :func:`app.services.access.authorize`).
    """

    def dependency(pid: PathId, request: Request, user: SignedIn, db: DbSession) -> ProjectAccess:
        grant = access_service.authorize(
            db,
            project_id=pid,
            user_id=user.id,
            is_admin=user.is_admin,
            allowed_roles=roles,
            write=request.method not in _SAFE_METHODS,
        )
        return ProjectAccess(user=user, project=grant.project, role=grant.role)

    return dependency


AnyMember = Annotated[ProjectAccess, Depends(require_project_role())]
Owner = Annotated[ProjectAccess, Depends(require_project_role("owner"))]
OwnerOrAdjudicator = Annotated[ProjectAccess, Depends(require_project_role("owner", "adjudicator"))]
Reviewer = Annotated[ProjectAccess, Depends(require_project_role("reviewer"))]
