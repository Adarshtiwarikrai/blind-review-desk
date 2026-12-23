from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models import ProjectMember, User


def memberships_of(db: Session, user_id: int) -> list[ProjectMember]:
    return list(
        db.execute(
            select(ProjectMember)
            .where(ProjectMember.user_id == user_id)
            .order_by(ProjectMember.project_id)
        ).scalars()
    )


def add(db: Session, *, project_id: int, user_id: int, role: str) -> ProjectMember:
    member = ProjectMember(project_id=project_id, user_id=user_id, role=role)
    db.add(member)
    db.flush()
    return member


def get(db: Session, *, project_id: int, user_id: int) -> tuple[ProjectMember, User] | None:
    row = db.execute(
        select(ProjectMember, User)
        .join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project_id, ProjectMember.user_id == user_id)
    ).one_or_none()
    return None if row is None else (row[0], row[1])


def list_page(
    db: Session, *, project_id: int, after_user_id: int | None, limit: int
) -> list[tuple[ProjectMember, User]]:
    """Members with their user in one joined query, in user id order."""
    statement = (
        select(ProjectMember, User)
        .join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project_id)
        .order_by(ProjectMember.user_id)
        .limit(limit)
    )
    if after_user_id is not None:
        statement = statement.where(ProjectMember.user_id > after_user_id)
    return [(row[0], row[1]) for row in db.execute(statement)]


def count_owners(db: Session, project_id: int) -> int:
    return db.execute(
        select(func.count())
        .select_from(ProjectMember)
        .where(ProjectMember.project_id == project_id, ProjectMember.role == "owner")
    ).scalar_one()


def remove(db: Session, *, project_id: int, user_id: int) -> None:
    db.execute(
        delete(ProjectMember).where(
            ProjectMember.project_id == project_id, ProjectMember.user_id == user_id
        )
    )
