from typing import Annotated

from fastapi import APIRouter, Depends, Query

from app.deps import Admin, DbSession, PathId
from app.errors import error_responses
from app.pagination import Page, PageParams, page_params
from app.schemas.base import SafeText
from app.schemas.users import UserCreate, UserOut, UserUpdate
from app.services import users as users_service

router = APIRouter(prefix="/users", tags=["users"])


@router.get(
    "",
    response_model=Page[UserOut],
    summary="List users, optionally filtered by an email or name prefix",
    responses=error_responses(400, 401, 403, 422),
)
def list_users(
    _: Admin,
    db: DbSession,
    page: Annotated[PageParams, Depends(page_params)],
    q: Annotated[SafeText | None, Query(max_length=254)] = None,
) -> Page[UserOut]:
    return users_service.list_users(db, prefix=q, page=page).to_page(UserOut.model_validate)


@router.post(
    "",
    response_model=UserOut,
    status_code=201,
    summary="Create a user account",
    responses=error_responses(400, 401, 403, 409, 422),
)
def create_user(body: UserCreate, _: Admin, db: DbSession) -> UserOut:
    return UserOut.model_validate(users_service.create_user(db, body))


@router.patch(
    "/{user_id}",
    response_model=UserOut,
    summary="Change a user's name or admin flag, or reset the password",
    responses=error_responses(400, 401, 403, 404, 409, 422),
)
def update_user(user_id: PathId, body: UserUpdate, admin: Admin, db: DbSession) -> UserOut:
    user = users_service.update_user(db, user_id=user_id, data=body, actor_id=admin.id)
    return UserOut.model_validate(user)
