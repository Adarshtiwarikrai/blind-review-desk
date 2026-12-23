"""Shared FastAPI dependencies.

``current_user`` and ``require_project_role`` are scaffold stubs with their final signatures, so
routers can already declare their auth requirements. Milestone 1 (Track A) replaces the bodies with
the session-cookie lookup and the membership check; the call sites do not change.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Literal

from fastapi import Depends
from sqlalchemy.orm import Session

from app.db import get_db
from app.errors import ApiError

ProjectRole = Literal["owner", "reviewer", "adjudicator"]

DbSession = Annotated[Session, Depends(get_db)]


@dataclass(frozen=True, slots=True)
class CurrentUser:
    id: int
    email: str
    display_name: str
    is_admin: bool


def current_user() -> CurrentUser:
    """Resolve the caller from the ``kd_session`` cookie. Stub: nobody is signed in yet."""
    raise ApiError.unauthenticated()


def require_project_role(*roles: ProjectRole) -> Callable[..., CurrentUser]:
    """Build a dependency that admits members of project ``pid`` holding one of ``roles``.

    No roles means any member. Non-members get 404 ``not_found`` rather than 403, so the API does
    not leak which projects exist. Stub: nobody is a member yet.
    """

    def dependency(
        pid: int,
        user: Annotated[CurrentUser, Depends(current_user)],
    ) -> CurrentUser:
        raise ApiError.not_found()

    return dependency
