from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy.exc import SQLAlchemyError

from app.db import ping
from app.deps import DbSession
from app.errors import ApiError, ErrorEnvelope

router = APIRouter(tags=["health"])


class Health(BaseModel):
    status: Literal["ok"]


@router.get(
    "/healthz",
    response_model=Health,
    summary="Liveness plus database ping",
    responses={503: {"model": ErrorEnvelope, "description": "The database is unreachable"}},
)
def healthz(db: DbSession) -> Health:
    try:
        ping(db)
    except SQLAlchemyError as exc:
        raise ApiError(503, "db_unavailable", "The database is unreachable.") from exc
    return Health(status="ok")
