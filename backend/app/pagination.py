"""Keyset pagination helpers (docs/SPEC.md section 3.4).

A cursor is the base64url encoding of a JSON array holding the sort key(s) and the id of the last
row on the page. Clients treat it as opaque. Repositories turn the decoded values into a
``WHERE (sort_key, id) > (:k, :id)`` predicate, so page cost does not grow with depth.
"""

import base64
import binascii
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated

from fastapi import Query
from pydantic import BaseModel

from app.errors import ApiError

DEFAULT_LIMIT = 25
MAX_LIMIT = 100
MAX_CURSOR_LENGTH = 512
# Ids are PostgreSQL bigints. A forged cursor can hold any integer; one outside this range would
# fail inside the database instead of being refused here.
_BIGINT_MIN, _BIGINT_MAX = -(2**63), 2**63 - 1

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


def decode_id_cursor(cursor: str | None) -> int | None:
    """Decode the cursor of a list sorted by id alone; ``None`` means the first page."""
    if cursor is None:
        return None
    (value,) = decode_cursor(cursor, size=1)
    if not isinstance(value, int) or not _is_bigint(value):
        raise _invalid_cursor()
    return value


def _is_bigint(value: CursorValue) -> bool:
    return (
        isinstance(value, int)
        and not isinstance(value, bool)
        and _BIGINT_MIN <= value <= _BIGINT_MAX
    )


def encode_time_cursor(moment: datetime, row_id: int) -> str:
    """The cursor of a list sorted by a timestamp, with the id as the tie-breaker."""
    return encode_cursor(moment.isoformat(), row_id)


def decode_time_cursor(cursor: str | None) -> tuple[datetime, int] | None:
    """Decode what :func:`encode_time_cursor` made; ``None`` means the first page."""
    if cursor is None:
        return None
    moment, row_id = decode_cursor(cursor, size=2)
    if not isinstance(moment, str) or not isinstance(row_id, int) or not _is_bigint(row_id):
        raise _invalid_cursor()
    try:
        parsed = datetime.fromisoformat(moment)
    except ValueError as exc:
        raise _invalid_cursor() from exc
    # A naive timestamp would be compared in the server's time zone; ours always carry one.
    if parsed.tzinfo is None:
        raise _invalid_cursor()
    return parsed, row_id


@dataclass(frozen=True, slots=True)
class Slice[T]:
    """One page of rows as the service layer sees it, before the router shapes the response."""

    items: list[T]
    next_cursor: str | None

    def to_page[S](self, convert: Callable[[T], S]) -> Page[S]:
        return Page(items=[convert(item) for item in self.items], next_cursor=self.next_cursor)


def cut_page[T](rows: Sequence[T], limit: int, cursor_of: Callable[[T], str]) -> Slice[T]:
    """Turn ``limit + 1`` fetched rows into a page.

    Fetching one extra row tells whether another page exists without a count query; the cursor
    is built from the last row that is actually returned.
    """
    if len(rows) > limit:
        items = list(rows[:limit])
        return Slice(items=items, next_cursor=cursor_of(items[-1]))
    return Slice(items=list(rows), next_cursor=None)


def _invalid_cursor() -> ApiError:
    return ApiError(400, "invalid_cursor", "The cursor is not valid.")
