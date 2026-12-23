"""Who may do what in a project (docs/SPEC.md section 3.4, the Auth column)."""

from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Project
from app.repos import projects as projects_repo


@dataclass(frozen=True, slots=True)
class Grant:
    project: Project
    # ``None`` for an admin who is not a member of the project.
    role: str | None


def authorize(
    db: Session,
    *,
    project_id: int,
    user_id: int,
    is_admin: bool,
    allowed_roles: Collection[str],
    write: bool,
) -> Grant:
    """Admit the user to the project or raise.

    - Not a member and not an admin: 404, the same answer as for a project that does not exist,
      so the API does not reveal which projects exist.
    - A member passes when their role is in ``allowed_roles`` (empty means any member).
    - An admin passes every read, and a write only where owners are allowed.
    - Anyone else who can see the project gets 403.
    """
    found = projects_repo.get_with_role(db, project_id, user_id)
    if found is None:
        raise ApiError.not_found()
    project, role = found
    if role is None and not is_admin:
        raise ApiError.not_found()

    passes_as_member = role is not None and (not allowed_roles or role in allowed_roles)
    passes_as_admin = is_admin and (not write or "owner" in allowed_roles)
    if not (passes_as_member or passes_as_admin):
        raise ApiError.forbidden()
    return Grant(project=project, role=role)
