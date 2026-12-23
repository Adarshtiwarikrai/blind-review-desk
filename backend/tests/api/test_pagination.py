"""The ``limit`` and ``cursor`` query parameters as a router sees them."""

from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.pagination import PageParams, decode_cursor, encode_cursor, page_params


@pytest.fixture(autouse=True)
def page_route(app: FastAPI) -> None:
    @app.get("/probe/page")
    def page(params: Annotated[PageParams, Depends(page_params)]) -> dict[str, object]:
        after = decode_cursor(params.cursor, size=1)[0] if params.cursor else None
        return {"limit": params.limit, "after": after}


def test_defaults(client: TestClient) -> None:
    assert client.get("/probe/page").json() == {"limit": 25, "after": None}


def test_cursor_round_trips_through_the_query_string(client: TestClient) -> None:
    response = client.get("/probe/page", params={"limit": 100, "cursor": encode_cursor(41)})

    assert response.json() == {"limit": 100, "after": 41}


@pytest.mark.parametrize("limit", [0, 101])
def test_limit_out_of_range_is_422(client: TestClient, limit: int) -> None:
    response = client.get("/probe/page", params={"limit": limit})

    assert response.status_code == 422
    assert response.json()["error"]["details"][0]["field"] == "limit"


def test_undecodable_cursor_is_400(client: TestClient) -> None:
    response = client.get("/probe/page", params={"cursor": "!!!"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_cursor"
