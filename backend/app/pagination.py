"""Keyset pagination helpers (docs/SPEC.md section 3.4).

A cursor is the base64url encoding of a JSON array holding the sort key(s) and the id of the last
row on the page. Clients treat it as opaque. Repositories turn the decoded values into a
``WHERE (sort_key, id) > (:k, :id)`` predicate, so page cost does not grow with depth.
"""

import base64
import binascii
import json
from dataclasses import dataclass
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel

from app.errors import ApiError

DEFAULT_LIMIT = 25
MAX_LIMIT = 100
MAX_CURSOR_LENGTH = 512

type CursorValue = str | int | float | bool | None


class Page[T](BaseModel):
    items: list[T]
    next_cursor: str | None


@dataclass(frozen=True, slots=True)
class PageParams:
    limit: int
    cursor: str | None


def page_params(
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    cursor: Annotated[str | None, Query(max_length=MAX_CURSOR_LENGTH)] = None,
) -> PageParams:
    """FastAPI dependency for the ``limit`` and ``cursor`` query parameters."""
    return PageParams(limit=limit, cursor=cursor)


def encode_cursor(*values: CursorValue) -> str:
    """Encode the sort key(s) and id of the last row of a page."""
    raw = json.dumps(list(values), separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def decode_cursor(cursor: str, *, size: int) -> list[CursorValue]:
    """Decode a cursor into exactly ``size`` scalar values, or raise 400 ``invalid_cursor``."""
    try:
        padded = cursor.encode("ascii") + b"=" * (-len(cursor) % 4)
        values = json.loads(base64.b64decode(padded, altchars=b"-_", validate=True))
    except (ValueError, binascii.Error) as exc:
        raise _invalid_cursor() from exc
    if (
        not isinstance(values, list)
        or len(values) != size
        or not all(value is None or isinstance(value, str | int | float) for value in values)
    ):
        raise _invalid_cursor()
    return values


def _invalid_cursor() -> ApiError:
    return ApiError(400, "invalid_cursor", "The cursor is not valid.")
