from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.models import Item, Project, ProjectMember


def get_with_role(db: Session, project_id: int, user_id: int) -> tuple[Project, str | None] | None:
    """The project and the user's role in it (``None`` when not a member), in one query."""
    row = db.execute(
        select(Project, ProjectMember.role)
        .outerjoin(
            ProjectMember,
            and_(ProjectMember.project_id == Project.id, ProjectMember.user_id == user_id),
        )
        .where(Project.id == project_id)
    ).one_or_none()
    return None if row is None else (row[0], row[1])


def lock(db: Session, project_id: int, *, shared: bool = False) -> Project:
    """Re-read the project under a row lock held until the transaction ends.

    Exclusive by default, for changes to the project itself; ``shared`` for work that only needs
    the project to stay as it is (status, settings) while it runs.
    """
    return db.execute(
        select(Project)
        .where(Project.id == project_id)
        .with_for_update(read=shared)
        .execution_options(populate_existing=True)
    ).scalar_one()


def add(db: Session, project: Project) -> Project:
    db.add(project)
    db.flush()
    return project


def list_page(
    db: Session,
    *,
    user_id: int,
    include_all: bool,
    status: str | None,
    before_id: int | None,
    limit: int,
) -> list[tuple[Project, str | None]]:
    """Projects, newest first, each with the user's role.

    Only the user's own projects unless ``include_all`` (admins), in which case the role is
    ``None`` for projects they do not belong to.
    """
    membership = and_(ProjectMember.project_id == Project.id, ProjectMember.user_id == user_id)
    statement = select(Project, ProjectMember.role).order_by(Project.id.desc()).limit(limit)
    statement = (
        statement.outerjoin(ProjectMember, membership)
        if include_all
        else statement.join(ProjectMember, membership)
    )
    if status is not None:
        statement = statement.where(Project.status == status)
    if before_id is not None:
        statement = statement.where(Project.id < before_id)
    return [(row[0], row[1]) for row in db.execute(statement)]


def item_counts(db: Session, project_ids: list[int]) -> dict[int, dict[str, int]]:
    """Item counts by status for several projects in one grouped query."""
    counts: dict[int, dict[str, int]] = {project_id: {} for project_id in project_ids}
    if not project_ids:
        return counts
    rows = db.execute(
        select(Item.project_id, Item.status, func.count())
        .where(Item.project_id.in_(project_ids))
        .group_by(Item.project_id, Item.status)
    )
    for project_id, status, count in rows:
        counts[project_id][status] = count
    return counts
