import base64
import json

import pytest

from app.errors import ApiError
from app.pagination import CursorValue, decode_cursor, decode_id_cursor, encode_cursor


def _raw(value: object) -> str:
    return base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()


@pytest.mark.parametrize(
    "values",
    [
        (42,),
        ("2026-01-05T10:00:00+00:00", 7),
        (0.25, 1234567890123),
        (None, 3),
        ("needs ünïcode & symbols?/+=", 1),
    ],
)
def test_round_trip(values: tuple[CursorValue, ...]) -> None:
    cursor = encode_cursor(*values)

    assert decode_cursor(cursor, size=len(values)) == list(values)


def test_cursor_is_url_safe_and_unpadded() -> None:
    cursor = encode_cursor("??>>~~", 1)

    assert not set(cursor) & set("+/=")


@pytest.mark.parametrize(
    "cursor",
    [
        "",
        "not base64 at all!",
        "é",
        _raw({"id": 1}),
        _raw([1]),
        _raw([1, 2, 3]),
        _raw([[1], 2]),
        base64.urlsafe_b64encode(b"\xff\xfe").decode(),
    ],
)
def test_invalid_cursor_is_rejected(cursor: str) -> None:
    with pytest.raises(ApiError) as caught:
        decode_cursor(cursor, size=2)

    assert caught.value.status_code == 400
    assert caught.value.code == "invalid_cursor"


@pytest.mark.parametrize("value", [-(2**63), -1, 0, 1, 2**63 - 1])
def test_id_cursor_accepts_every_bigint(value: int) -> None:
    assert decode_id_cursor(encode_cursor(value)) == value


@pytest.mark.parametrize("value", [2**63, -(2**63) - 1, 10**30])
def test_id_cursor_outside_bigint_is_rejected(value: int) -> None:
    with pytest.raises(ApiError) as raised:
        decode_id_cursor(encode_cursor(value))
    assert (raised.value.status_code, raised.value.code) == (400, "invalid_cursor")
