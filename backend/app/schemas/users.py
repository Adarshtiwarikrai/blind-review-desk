from typing import Self

from pydantic import model_validator

from app.schemas.base import DisplayName, Email, Password, RequestModel, ResponseModel


class UserOut(ResponseModel):
    id: int
    email: str
    display_name: str
    is_admin: bool


class UserCreate(RequestModel):
    email: Email
    display_name: DisplayName
    password: Password
    is_admin: bool = False


class UserUpdate(RequestModel):
    display_name: DisplayName | None = None
    is_admin: bool | None = None
    password: Password | None = None

    @model_validator(mode="after")
    def _at_least_one_field(self) -> Self:
        if not self.model_fields_set:
            raise ValueError("send at least one field to change")
        return self
