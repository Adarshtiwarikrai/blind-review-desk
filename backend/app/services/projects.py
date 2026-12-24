"""Project lifecycle: draft -> active -> archived."""

from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import Project
from app.pagination import PageParams, Slice, cut_page, decode_id_cursor, encode_cursor
from app.repos import assignments as assignments_repo
from app.repos import audit as audit_repo
from app.repos import criteria as criteria_repo
from app.repos import members as members_repo
from app.repos import projects as projects_repo
from app.schemas.projects import ProjectCreate, ProjectUpdate


@dataclass(frozen=True, slots=True)
class ProjectView:
    """A project as one caller sees it."""

    project: Project
    my_role: str | None
    item_counts: dict[str, int]


def archived() -> ApiError:
    """An archived project is read-only: its settings, rubric, items and reviews are final."""
    return ApiError.conflict(
        "project_archived", "This project is archived and can no longer be changed."
    )


def _name_taken() -> ApiError:
    return ApiError.conflict("project_name_taken", "A project with this name already exists.")


def view(db: Session, project: Project, my_role: str | None) -> ProjectView:
    counts = projects_repo.item_counts(db, [project.id])[project.id]
    return ProjectView(project=project, my_role=my_role, item_counts=counts)


def list_projects(
    db: Session, *, user_id: int, is_admin: bool, status: str | None, page: PageParams
) -> Slice[ProjectView]:
    rows = projects_repo.list_page(
        db,
        user_id=user_id,
        include_all=is_admin,
        status=status,
        before_id=decode_id_cursor(page.cursor),
        limit=page.limit + 1,
    )
    slice_ = cut_page(rows, page.limit, lambda row: encode_cursor(row[0].id))
    counts = projects_repo.item_counts(db, [project.id for project, _ in slice_.items])
    return Slice(
        items=[
            ProjectView(project=project, my_role=role, item_counts=counts[project.id])
            for project, role in slice_.items
        ],
        next_cursor=slice_.next_cursor,
    )


def create_project(db: Session, *, data: ProjectCreate, user_id: int) -> ProjectView:
    """Create a draft project; the creator becomes its first owner."""
    project = Project(
        name=data.name,
        description=data.description,
        reviews_per_item=data.reviews_per_item,
        lease_minutes=data.lease_minutes,
        adjudication_threshold=data.adjudication_threshold,
        blind_model_labels=data.blind_model_labels,
        created_by=user_id,
    )
    try:
        projects_repo.add(db, project)
    except IntegrityError as exc:
        db.rollback()
        raise _name_taken() from exc
    members_repo.add(db, project_id=project.id, user_id=user_id, role="owner")
    db.commit()
    return ProjectView(project=project, my_role="owner", item_counts={})


def update_project(
    db: Session, *, project_id: int, data: ProjectUpdate, my_role: str | None
) -> ProjectView:
    project = projects_repo.lock(db, project_id)
    if project.status == "archived":
        db.rollback()
        raise archived()
    changes = data.model_dump(exclude_unset=True, exclude_none=True)

    # Items copy reviews_per_item when they are imported and reviewing starts at publish, so the
    # value is fixed from then on. Sending the unchanged value is allowed: forms post every field.
    new_reviews_per_item = changes.get("reviews_per_item", project.reviews_per_item)
    if new_reviews_per_item != project.reviews_per_item and project.status != "draft":
        db.rollback()
        raise ApiError.conflict(
            "project_not_draft",
            "Reviews per item can only be changed while the project is a draft.",
        )

    for field, value in changes.items():
        setattr(project, field, value)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise _name_taken() from exc
    return view(db, project, my_role)


def publish_project(
    db: Session, *, project_id: int, actor_id: int, my_role: str | None
) -> ProjectView:
    """draft -> active. From here on the rubric is frozen and reviewers can claim items."""
    project = projects_repo.lock(db, project_id)
    if project.status != "draft":
        db.rollback()
        raise ApiError.conflict("project_not_draft", "Only a draft project can be published.")
    if criteria_repo.count(db, project_id) == 0:
        db.rollback()
        raise ApiError.conflict("rubric_empty", "Add at least one criterion before publishing.")

    project.status = "active"
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=actor_id,
        action="project.published",
        entity="project",
        entity_id=project_id,
    )
    db.commit()
    return view(db, project, my_role)


def archive_project(
    db: Session, *, project_id: int, actor_id: int, my_role: str | None
) -> ProjectView:
    """active -> archived. Nothing is deleted; the project is read-only from here on.

    Two transactions. The first flips the status under the project row lock; no claim can be
    created after it (see ``assignments.claim``). The second ends the claims that were open at
    that moment, as if their leases had run out: drafts stay readable, slots are given back,
    and nothing is submitted into an archived project. It cannot run inside the first, which
    holds the project lock: the queue locks assignments and items before the project.
    """
    project = projects_repo.lock(db, project_id)
    if project.status != "active":
        db.rollback()
        raise ApiError.conflict("project_not_active", "Only an active project can be archived.")

    project.status = "archived"
    audit_repo.record(
        db,
        project_id=project_id,
        actor_id=actor_id,
        action="project.archived",
        entity="project",
        entity_id=project_id,
    )
    db.commit()

    assignments_repo.end_claims(db, project_id=project_id)
    db.commit()
    return view(db, project, my_role)
