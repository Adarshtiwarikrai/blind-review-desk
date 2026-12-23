from app.schemas.base import ResponseModel


class UserOut(ResponseModel):
    id: int
    email: str
    display_name: str
    is_admin: bool
