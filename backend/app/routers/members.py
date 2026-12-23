from typing import Annotated

from fastapi import APIRouter, Depends

from app.deps import AnyMember, DbSession, Owner, PathId
from app.errors import error_responses
from app.pagination import Page, PageParams, page_params
from app.schemas.members import MemberAdd, MemberOut, MemberUpdate
from app.services import members as members_service
from app.services.members import Member

router = APIRouter(prefix="/projects/{pid}/members", tags=["members"])


def _to_out(row: Member) -> MemberOut:
    member, user = row
    return MemberOut.model_validate(
        {
            "user_id": user.id,
            "email": user.email,
            "display_name": user.display_name,
            "role": member.role,
            "added_at": member.added_at,
        }
    )


@router.get(
    "",
    response_model=Page[MemberOut],
    summary="Members of the project",
    responses=error_responses(400, 401, 404, 422),
)
def list_members(
    access: AnyMember, db: DbSession, page: Annotated[PageParams, Depends(page_params)]
) -> Page[MemberOut]:
    return members_service.list_members(db, project_id=access.project.id, page=page).to_page(
        _to_out
    )


@router.post(
    "",
    response_model=MemberOut,
    status_code=201,
    summary="Add an existing user to the project by email",
    responses=error_responses(401, 403, 404, 409, 422),
)
def add_member(body: MemberAdd, access: Owner, db: DbSession) -> MemberOut:
    return _to_out(
        members_service.add_member(
            db,
            project_id=access.project.id,
            email=body.email,
            role=body.role,
            actor_id=access.user.id,
        )
    )


@router.patch(
    "/{uid}",
    response_model=MemberOut,
    summary="Change a member's role",
    responses=error_responses(401, 403, 404, 409, 422),
)
def change_role(uid: PathId, body: MemberUpdate, access: Owner, db: DbSession) -> MemberOut:
    return _to_out(
        members_service.change_role(
            db,
            project_id=access.project.id,
            user_id=uid,
            role=body.role,
            actor_id=access.user.id,
        )
    )


@router.delete(
    "/{uid}",
    status_code=204,
    summary="Remove a member from the project",
    responses=error_responses(401, 403, 404, 409, 422),
)
def remove_member(uid: PathId, access: Owner, db: DbSession) -> None:
    members_service.remove_member(
        db, project_id=access.project.id, user_id=uid, actor_id=access.user.id
    )
