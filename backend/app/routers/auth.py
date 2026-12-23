from fastapi import APIRouter, Request, Response

from app.deps import Clock, DbSession, SignedIn, clear_session_cookie, session_token
from app.deps import set_session_cookie as set_cookie
from app.errors import error_responses
from app.schemas.auth import LoginRequest, Me, Membership
from app.schemas.users import UserOut
from app.services import auth as auth_service

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post(
    "/login",
    response_model=UserOut,
    summary="Sign in and receive the session cookie",
    responses=error_responses(400, 401, 403, 422, 429),
)
def login(body: LoginRequest, response: Response, db: DbSession, clock: Clock) -> UserOut:
    session = auth_service.login(db, email=body.email, password=body.password, now=clock)
    set_cookie(response, session.token, expires_at=session.expires_at, now=clock)
    return UserOut.model_validate(session.user)


@router.post(
    "/logout",
    status_code=204,
    summary="Delete the session and clear the cookie",
    responses=error_responses(401, 403),
)
def logout(request: Request, response: Response, db: DbSession, _: SignedIn) -> None:
    auth_service.logout(db, token=session_token(request))
    clear_session_cookie(response)


@router.get(
    "/me",
    response_model=Me,
    summary="The signed-in user and their project memberships",
    responses=error_responses(401),
)
def me(user: SignedIn, db: DbSession) -> Me:
    memberships = auth_service.memberships(db, user_id=user.id)
    return Me(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        is_admin=user.is_admin,
        memberships=[Membership.model_validate(row) for row in memberships],
    )
