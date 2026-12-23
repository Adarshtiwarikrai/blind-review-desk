from typing import Annotated

from fastapi import APIRouter, Depends

from app.deps import AnyMember, DbSession, Owner, SignedIn
from app.errors import error_responses
from app.pagination import Page, PageParams, page_params
from app.schemas.projects import (
    ProjectCreate,
    ProjectOut,
    ProjectStatus,
    ProjectUpdate,
)
from app.services import projects as projects_service
from app.services.projects import ProjectView

router = APIRouter(prefix="/projects", tags=["projects"])


def _to_out(view: ProjectView) -> ProjectOut:
    project = view.project
    return ProjectOut.model_validate(
        {
            "id": project.id,
            "name": project.name,
            "description": project.description,
            "status": project.status,
            "reviews_per_item": project.reviews_per_item,
            "lease_minutes": project.lease_minutes,
            "adjudication_threshold": float(project.adjudication_threshold),
            "blind_model_labels": project.blind_model_labels,
            "my_role": view.my_role,
            "item_counts": view.item_counts,
            "created_at": project.created_at,
        }
    )


@router.get(
    "",
    response_model=Page[ProjectOut],
    summary="Projects the caller belongs to (all projects for an admin), newest first",
    responses=error_responses(400, 401, 422),
)
def list_projects(
    user: SignedIn,
    db: DbSession,
    page: Annotated[PageParams, Depends(page_params)],
    status: ProjectStatus | None = None,
) -> Page[ProjectOut]:
    return projects_service.list_projects(
        db, user_id=user.id, is_admin=user.is_admin, status=status, page=page
    ).to_page(_to_out)


@router.post(
    "",
    response_model=ProjectOut,
    status_code=201,
    summary="Create a draft project; the caller becomes its owner",
    responses=error_responses(400, 401, 403, 409, 422),
)
def create_project(body: ProjectCreate, user: SignedIn, db: DbSession) -> ProjectOut:
    return _to_out(projects_service.create_project(db, data=body, user_id=user.id))


@router.get(
    "/{pid}",
    response_model=ProjectOut,
    summary="One project with the caller's role and item counts by status",
    responses=error_responses(401, 404, 422),
)
def get_project(access: AnyMember, db: DbSession) -> ProjectOut:
    return _to_out(projects_service.view(db, access.project, access.role))


@router.patch(
    "/{pid}",
    response_model=ProjectOut,
    summary="Edit name, description and settings",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def update_project(body: ProjectUpdate, access: Owner, db: DbSession) -> ProjectOut:
    return _to_out(
        projects_service.update_project(
            db, project_id=access.project.id, data=body, my_role=access.role
        )
    )


@router.post(
    "/{pid}/publish",
    response_model=ProjectOut,
    summary="Publish a draft project, freezing its rubric",
    responses=error_responses(401, 403, 404, 409, 422),
)
def publish_project(access: Owner, db: DbSession) -> ProjectOut:
    return _to_out(
        projects_service.publish_project(
            db, project_id=access.project.id, actor_id=access.user.id, my_role=access.role
        )
    )


@router.post(
    "/{pid}/archive",
    response_model=ProjectOut,
    summary="Archive an active project",
    responses=error_responses(401, 403, 404, 409, 422),
)
def archive_project(access: Owner, db: DbSession) -> ProjectOut:
    return _to_out(
        projects_service.archive_project(
            db, project_id=access.project.id, actor_id=access.user.id, my_role=access.role
        )
    )
