"""The error envelope must be identical for every failure path."""

import logging
from typing import Annotated

import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field

from app.deps import CurrentUser, ProjectAccess, current_user, require_project_role
from app.errors import ApiError, ErrorDetail


class Widget(BaseModel):
    name: str = Field(min_length=3)
    size: int


@pytest.fixture
def probe(app: FastAPI) -> FastAPI:
    """The real application plus a few routes that exist only to trigger each handler."""

    @app.get("/probe/api-error")
    def api_error() -> None:
        raise ApiError.conflict("rubric_frozen", "The rubric is frozen.")

    @app.get("/probe/validation")
    def validation() -> None:
        raise ApiError.validation([ErrorDetail(field="criteria.0.key", issue="duplicate key")])

    @app.get("/probe/forbidden")
    def forbidden() -> None:
        raise ApiError.forbidden()

    @app.get("/probe/teapot")
    def teapot() -> None:
        raise HTTPException(status_code=418, detail="teapot", headers={"X-Probe": "1"})

    @app.get("/probe/crash")
    def crash() -> None:
        raise RuntimeError("secret internal detail")

    @app.post("/probe/widgets")
    def create_widget(widget: Widget) -> Widget:
        return widget

    @app.get("/probe/me")
    def me(user: Annotated[CurrentUser, Depends(current_user)]) -> dict[str, int]:
        return {"id": user.id}

    @app.get("/probe/projects/{pid}")
    def project(
        access: Annotated[ProjectAccess, Depends(require_project_role("owner"))],
    ) -> dict[str, int]:
        return {"id": access.user.id}

    return app


@pytest.mark.usefixtures("probe")
class TestErrorEnvelope:
    def test_api_error(self, client: TestClient) -> None:
        response = client.get("/probe/api-error")

        assert response.status_code == 409
        assert response.json() == {
            "error": {"code": "rubric_frozen", "message": "The rubric is frozen.", "details": []}
        }

    def test_service_validation_error_lists_details(self, client: TestClient) -> None:
        response = client.get("/probe/validation")

        assert response.status_code == 422
        assert response.json()["error"]["code"] == "validation_failed"
        assert response.json()["error"]["details"] == [
            {"field": "criteria.0.key", "issue": "duplicate key"}
        ]

    def test_forbidden(self, client: TestClient) -> None:
        response = client.get("/probe/forbidden")

        assert response.status_code == 403
        assert response.json()["error"]["code"] == "forbidden"

    def test_request_validation_maps_field_paths(self, client: TestClient) -> None:
        response = client.post("/probe/widgets", json={"name": "ab"})

        assert response.status_code == 422
        error = response.json()["error"]
        assert error["code"] == "validation_failed"
        assert sorted(detail["field"] for detail in error["details"]) == ["name", "size"]
        assert all(detail["issue"] for detail in error["details"])

    def test_malformed_json_is_400(self, client: TestClient) -> None:
        response = client.post(
            "/probe/widgets", content="{not json", headers={"Content-Type": "application/json"}
        )

        assert response.status_code == 400
        assert response.json()["error"]["code"] == "malformed_request"

    def test_unknown_route_is_not_found(self, client: TestClient) -> None:
        response = client.get("/api/v1/nope")

        assert response.status_code == 404
        assert response.json()["error"]["code"] == "not_found"

    def test_wrong_method_is_method_not_allowed(self, client: TestClient) -> None:
        response = client.post("/api/v1/healthz")

        assert response.status_code == 405
        assert response.json()["error"]["code"] == "method_not_allowed"

    def test_unmapped_http_status_keeps_headers(self, client: TestClient) -> None:
        response = client.get("/probe/teapot")

        assert response.status_code == 418
        assert response.json()["error"]["code"] == "http_418"
        assert response.headers["X-Probe"] == "1"

    def test_unhandled_error_hides_details_and_logs_the_request_id(
        self, client: TestClient, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.ERROR, logger="app.errors"):
            response = client.get("/probe/crash")

        assert response.status_code == 500
        error = response.json()["error"]
        assert error["code"] == "internal_error"
        assert "secret" not in response.text
        assert error["request_id"] == response.headers["X-Request-ID"]
        assert error["request_id"] in caplog.text


@pytest.mark.usefixtures("probe")
class TestAuthDependencies:
    def test_current_user_requires_a_session(self, client: TestClient) -> None:
        response = client.get("/probe/me")

        assert response.status_code == 401
        assert response.json()["error"]["code"] == "unauthenticated"

    def test_project_route_requires_a_session_first(self, client: TestClient) -> None:
        assert client.get("/probe/projects/1").status_code == 401

    def test_non_member_gets_404_not_403(self, app: FastAPI, client: TestClient) -> None:
        app.dependency_overrides[current_user] = lambda: CurrentUser(
            id=1, email="asha@example.test", display_name="Asha", is_admin=False
        )

        response = client.get("/probe/projects/1")

        assert response.status_code == 404
        assert response.json()["error"]["code"] == "not_found"
