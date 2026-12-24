"""Project membership. A project always keeps at least one owner."""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import ProjectMember, User
from app.repos import assignments as assignments_repo
from app.repos import audit as audit_repo
from app.repos import members as members_repo
from app.repos import projects as projects_repo
from app.repos import users as users_repo

type Member = tuple[ProjectMember, User]


def _last_owner() -> ApiError:
    return ApiError.conflict("last_owner", "A project must keep at least one owner.")


def list_members(db: Session, *, project_id: int) -> list[Member]:
    return members_repo.list_all(db, project_id)


def add_member(db: Session, *, project_id: int, email: str, role: str, actor_id: int) -> Member:
    user = users_repo.get_by_email(db, email)
    if user is None:
        raise ApiError.not_found("user_not_found", "No user has this email address.")
    try:
        member = members_repo.add(db, project_id=project_id, user_id=user.id, role=role)
    except IntegrityError as exc:
        db.rollback()
        raise ApiError.conflict(
            "already_member", "This user is already a member of the project."
        ) from exc
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=actor_id,
        action="member.added",
        entity="member",
        entity_id=user.id,
        data={"role": role},
    )
    db.commit()
    return member, user


def _locked_member(db: Session, project_id: int, user_id: int) -> Member:
    """Lock the project row, then read the member.

    Every membership change of a project takes this lock first, so the "is this the last owner"
    check cannot be raced by another owner being demoted or removed at the same moment.
    """
    projects_repo.lock(db, project_id)
    found = members_repo.get(db, project_id=project_id, user_id=user_id)
    if found is None:
        db.rollback()
        raise ApiError.not_found()
    return found


def _end_claim(db: Session, project_id: int, user_id: int) -> None:
    """Someone who is no longer a reviewer of the project cannot finish the item they hold.

    Their claim is ended at once, as if its lease had run out, so the slot does not stay taken
    for up to a whole lease. In a transaction of its own, after the membership change has been
    committed and the project row lock released (the queue locks assignments before projects).
    """
    assignments_repo.end_claims(db, project_id=project_id, reviewer_id=user_id)
    db.commit()


def change_role(db: Session, *, project_id: int, user_id: int, role: str, actor_id: int) -> Member:
    member, user = _locked_member(db, project_id, user_id)
    previous = member.role
    if previous == role:
        db.rollback()
        return member, user
    if previous == "owner" and members_repo.count_owners(db, project_id) == 1:
        db.rollback()
        raise _last_owner()

    member.role = role
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=actor_id,
        action="member.role_changed",
        entity="member",
        entity_id=user_id,
        data={"from": previous, "to": role},
    )
    db.commit()
    if previous == "reviewer":
        _end_claim(db, project_id, user_id)
    return member, user


def remove_member(db: Session, *, project_id: int, user_id: int, actor_id: int) -> None:
    member, _ = _locked_member(db, project_id, user_id)
    role = member.role
    if role == "owner" and members_repo.count_owners(db, project_id) == 1:
        db.rollback()
        raise _last_owner()

    members_repo.remove(db, project_id=project_id, user_id=user_id)
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=actor_id,
        action="member.removed",
        entity="member",
        entity_id=user_id,
        data={"role": role},
    )
    db.commit()
    if role == "reviewer":
        _end_claim(db, project_id, user_id)
