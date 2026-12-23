from datetime import datetime

from pydantic import BaseModel

from app.schemas.base import Email, RequestModel, Role


class MemberOut(BaseModel):
    user_id: int
    email: str
    display_name: str
    role: Role
    added_at: datetime


class MemberAdd(RequestModel):
    email: Email
    role: Role


class MemberUpdate(RequestModel):
    role: Role
