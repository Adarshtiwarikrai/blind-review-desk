from pydantic import Field

from app.schemas.base import RequestModel, ResponseModel, Role
from app.schemas.users import UserOut


class LoginRequest(RequestModel):
    # Deliberately loose: a malformed email must fail like a wrong one, not with a 422 that tells
    # the caller which part was wrong.
    email: str = Field(min_length=1, max_length=254)
    password: str = Field(min_length=1, max_length=1024)


class Membership(ResponseModel):
    project_id: int
    role: Role


class Me(UserOut):
    memberships: list[Membership]
