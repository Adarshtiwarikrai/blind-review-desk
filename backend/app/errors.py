"""The error envelope of docs/SPEC.md section 3.4 and the handlers that produce it.

Every error response has the shape
``{"error": {"code": "snake_case", "message": "human text", "details": [{"field", "issue"}]}}``.
Routers and services raise :class:`ApiError`; nothing else should build an error response.
"""

import logging
from collections.abc import Sequence
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.exc import DataError
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger("app.errors")

REQUEST_ID_HEADER = "X-Request-ID"

_HTTP_STATUS_CODES = {
    400: "bad_request",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    413: "payload_too_large",
    415: "unsupported_media_type",
}
_LOCATION_PREFIXES = {"body", "query", "path", "header", "cookie"}


class ErrorDetail(BaseModel):
    field: str
    issue: str


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[ErrorDetail] = []
    request_id: str | None = None


class ErrorEnvelope(BaseModel):
    error: ErrorBody


class ApiError(Exception):
    """An expected failure that maps to one HTTP status and one stable error code."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Sequence[ErrorDetail] = (),
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = list(details)

    @classmethod
    def unauthenticated(cls) -> "ApiError":
        return cls(401, "unauthenticated", "Sign in to continue.")

    @classmethod
    def forbidden(cls, code: str = "forbidden", message: str = "Not allowed.") -> "ApiError":
        return cls(403, code, message)

    @classmethod
    def not_found(cls, code: str = "not_found", message: str = "Not found.") -> "ApiError":
        return cls(404, code, message)

    @classmethod
    def conflict(cls, code: str, message: str) -> "ApiError":
        return cls(409, code, message)

    @classmethod
    def validation(cls, details: Sequence[ErrorDetail]) -> "ApiError":
        return cls(422, "validation_failed", "Some fields are invalid.", details)


def error_responses(*status_codes: int) -> dict[int | str, dict[str, Any]]:
    """OpenAPI ``responses`` entries declaring the error envelope for each status code."""
    return {status: {"model": ErrorEnvelope} for status in status_codes}


def request_id_of(request: Request) -> str | None:
    value: str | None = getattr(request.state, "request_id", None)
    return value


def envelope(
    status_code: int,
    code: str,
    message: str,
    details: Sequence[ErrorDetail] = (),
    request_id: str | None = None,
) -> JSONResponse:
    body = ErrorEnvelope(
        error=ErrorBody(code=code, message=message, details=list(details), request_id=request_id)
    )
    return JSONResponse(body.model_dump(exclude_none=True), status_code=status_code)


def _field_path(location: Sequence[Any]) -> str:
    parts = [str(part) for part in location]
    if len(parts) > 1 and parts[0] in _LOCATION_PREFIXES:
        parts = parts[1:]
    return ".".join(parts)


async def _handle_api_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ApiError)
    return envelope(exc.status_code, exc.code, exc.message, exc.details)


async def _handle_validation_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    errors = exc.errors()
    if any(error.get("type") == "json_invalid" for error in errors):
        return envelope(400, "malformed_request", "The request body is not valid JSON.")
    details = [
        ErrorDetail(field=_field_path(error.get("loc", ())), issue=str(error.get("msg", "invalid")))
        for error in errors
    ]
    return envelope(422, "validation_failed", "Some fields are invalid.", details)


async def _handle_http_exception(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    code = _HTTP_STATUS_CODES.get(exc.status_code, f"http_{exc.status_code}")
    response = envelope(exc.status_code, code, str(exc.detail))
    if exc.headers:
        response.headers.update(exc.headers)
    return response


async def _handle_data_error(request: Request, exc: Exception) -> JSONResponse:
    """Last line of defence for a NUL character in a text value.

    Request validation rejects NUL in every body field and text query parameter (see
    ``app.schemas.base``). Should a value ever slip past it, the driver refuses to send it to
    PostgreSQL; that is the client's mistake, so it is answered as one, and logged because it
    means a validator is missing. Any other data error is a server fault.
    """
    assert isinstance(exc, DataError)
    if "NUL" not in str(exc.orig):
        return await _handle_unexpected(request, exc)
    logger.warning(
        "a NUL character passed request validation request_id=%s method=%s path=%s",
        request_id_of(request),
        request.method,
        request.url.path,
    )
    return envelope(
        422,
        "validation_failed",
        "Some fields are invalid.",
        [ErrorDetail(field="", issue="must not contain NUL characters")],
    )


async def _handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
    request_id = request_id_of(request)
    logger.error(
        "unhandled error request_id=%s method=%s path=%s",
        request_id,
        request.method,
        request.url.path,
        exc_info=exc,
    )
    response = envelope(500, "internal_error", "Internal server error.", request_id=request_id)
    if request_id:
        response.headers[REQUEST_ID_HEADER] = request_id
    return response


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, _handle_api_error)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(DataError, _handle_data_error)
    app.add_exception_handler(Exception, _handle_unexpected)
