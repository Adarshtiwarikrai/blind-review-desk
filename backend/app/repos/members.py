from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import ProjectMember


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
