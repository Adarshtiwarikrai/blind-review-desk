from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.db import get_db


def test_healthz_reports_ok_when_database_answers(client: TestClient) -> None:
    response = client.get("/api/v1/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_healthz_reports_503_when_database_is_down(app: FastAPI, client: TestClient) -> None:
    class DownSession:
        def execute(self, *_: object) -> None:
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    app.dependency_overrides[get_db] = lambda: DownSession()

    response = client.get("/api/v1/healthz")

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "db_unavailable",
            "message": "The database is unreachable.",
            "details": [],
        }
    }


def test_every_response_carries_a_request_id(client: TestClient) -> None:
    generated = client.get("/api/v1/healthz").headers["X-Request-ID"]
    echoed = client.get("/api/v1/healthz", headers={"X-Request-ID": "trace-12345678"})
    replaced = client.get("/api/v1/healthz", headers={"X-Request-ID": "bad id\twith spaces"})

    assert len(generated) == 32
    assert echoed.headers["X-Request-ID"] == "trace-12345678"
    assert replaced.headers["X-Request-ID"] != "bad id\twith spaces"


def test_interactive_docs_are_disabled_but_the_schema_is_served(client: TestClient) -> None:
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert "/api/v1/healthz" in client.get("/api/v1/openapi.json").json()["paths"]
