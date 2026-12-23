"""Account administration. There is no self-signup: an admin creates every account."""

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import security
from app.errors import ApiError
from app.models import User
from app.pagination import PageParams, Slice, cut_page, decode_id_cursor, encode_cursor
from app.repos import auth as auth_repo
from app.repos import users as users_repo
from app.schemas.users import UserCreate, UserUpdate


def list_users(db: Session, *, prefix: str | None, page: PageParams) -> Slice[User]:
    rows = users_repo.list_page(
        db, prefix=prefix, after_id=decode_id_cursor(page.cursor), limit=page.limit + 1
    )
    return cut_page(rows, page.limit, lambda user: encode_cursor(user.id))


def create_user(db: Session, data: UserCreate) -> User:
    user = User(
        email=data.email,
        display_name=data.display_name,
        password_hash=security.hash_password(data.password),
        is_admin=data.is_admin,
    )
    try:
        users_repo.add(db, user)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise ApiError.conflict("email_taken", "A user with this email already exists.") from exc
    return user


def update_user(db: Session, *, user_id: int, data: UserUpdate, actor_id: int) -> User:
    user = users_repo.get(db, user_id, for_update=True)
    if user is None:
        raise ApiError.not_found()

    if data.display_name is not None:
        user.display_name = data.display_name
    if data.is_admin is not None:
        if user.id == actor_id and not data.is_admin:
            # Otherwise the last admin could lock everyone out of account management.
            db.rollback()
            raise ApiError.conflict(
                "cannot_demote_self", "Ask another admin to remove your admin rights."
            )
        user.is_admin = data.is_admin
    if data.password is not None:
        user.password_hash = security.hash_password(data.password)
        user.failed_logins = 0
        user.locked_until = None
        # A reset must end every session opened with the old password.
        auth_repo.delete_sessions_of(db, user.id)
    db.commit()
    return user
