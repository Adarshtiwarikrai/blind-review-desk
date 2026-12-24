"""No text input may reach PostgreSQL with a NUL character (docs/SPEC.md section 3.4, "Text").

PostgreSQL text cannot hold U+0000 and the driver refuses to send it, so a NUL that passes
request validation surfaces as 500 `internal_error` (QA defect D2: the login email, for an
anonymous caller, and the list filters).

The sweep is driven by the application's own OpenAPI document. Every text query parameter and
every string field of every JSON request body is found there, so a parameter or field added
later is swept without this file changing, and a new body endpoint fails
``test_every_json_body_is_swept`` until it is given a valid example below.
"""

import copy
import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.main import API_PREFIX, create_app
from app.models import Assignment, Criterion, Project, User
from tests.conftest import (
    PASSWORD,
    ClientFactory,
    FakeClock,
    ProjectFactory,
    UserFactory,
    add_criterion,
    add_items,
    error_code,
)

NUL = "\x00"
OPENAPI: dict[str, Any] = create_app().openapi()
HTTP_METHODS = ("get", "post", "put", "patch", "delete")

# A complete valid body for every endpoint that takes JSON: every string field of the schema is
# present, so each one can be poisoned in turn. `{email}` is replaced by an existing user's.
VALID_BODIES: dict[tuple[str, str], dict[str, Any]] = {
    ("post", "/auth/login"): {"email": "{email}", "password": PASSWORD},
    ("post", "/users"): {
        "email": "new.user@example.test",
        "display_name": "New User",
        "password": "a-long-enough-password",
        "is_admin": False,
    },
    ("patch", "/users/{user_id}"): {
        "display_name": "Renamed",
        "password": "another-long-password",
    },
    # Decimals may be sent as strings, so they are text inputs too.
    ("post", "/projects"): {
        "name": "Swept project",
        "description": "Any text.",
        "adjudication_threshold": "0.250",
    },
    ("patch", "/projects/{pid}"): {
        "name": "Renamed project",
        "description": "Other text.",
        "adjudication_threshold": "0.125",
    },
    ("post", "/projects/{pid}/members"): {"email": "{email}", "role": "reviewer"},
    ("patch", "/projects/{pid}/members/{uid}"): {"role": "adjudicator"},
    ("put", "/projects/{pid}/criteria"): {
        "criteria": [
            {
                "key": "verdict",
                "title": "Verdict",
                "description": "Would you publish it?",
                "kind": "nominal",
                "scale_min": 0,
                "scale_max": 1,
                "labels": [{"value": 0, "label": "No"}, {"value": 1, "label": "Yes"}],
                "weight": "1.50",
            }
        ]
    },
    ("patch", "/projects/{pid}/criteria/{cid}"): {
        "title": "New title",
        "description": "New description.",
    },
    # `{review_cid}` is replaced by the id of the criterion of the assignment's project.
    ("put", "/assignments/{aid}/draft"): {
        "scores": {"{review_cid}": {"value": 3, "rationale": "Mostly right."}},
        "comment": "Check the date.",
    },
    ("post", "/assignments/{aid}/submit"): {
        "scores": {"{review_cid}": {"value": 3, "rationale": "Mostly right."}},
        "comment": "One wrong date.",
    },
}


def _resolve(schema: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in schema:
        schema = OPENAPI["components"]["schemas"][schema["$ref"].rsplit("/", 1)[-1]]
    return schema


def _string_paths(schema: dict[str, Any], prefix: tuple[str, ...] = ()) -> set[tuple[str, ...]]:
    """Paths of every string-typed value a schema allows; list items are named ``[]``."""
    schema = _resolve(schema)
    paths: set[tuple[str, ...]] = set()
    for option in schema.get("anyOf", []):
        paths |= _string_paths(option, prefix)
    if schema.get("type") == "string":
        paths.add(prefix)
    if "items" in schema:
        paths |= _string_paths(schema["items"], (*prefix, "[]"))
    for name, child in schema.get("properties", {}).items():
        paths |= _string_paths(child, (*prefix, name))
    if isinstance(schema.get("additionalProperties"), dict):
        paths |= _string_paths(schema["additionalProperties"], (*prefix, "{}"))
    return paths


def _schema_path(leaf: tuple[str | int, ...]) -> tuple[str, ...]:
    """A path into an example body as `_string_paths` names it: list items are ``[]`` and the
    keys of a free-form object (written as ``{placeholder}`` in the examples) are ``{}``."""
    return tuple(
        "[]" if isinstance(part, int) else "{}" if part.startswith("{") else part for part in leaf
    )


def _string_leaves(value: Any, prefix: tuple[str | int, ...] = ()) -> list[tuple[str | int, ...]]:
    """Paths of every string actually present in a body."""
    if isinstance(value, str):
        return [prefix]
    if isinstance(value, dict):
        return [
            leaf for key, item in value.items() for leaf in _string_leaves(item, (*prefix, key))
        ]
    if isinstance(value, list):
        return [
            leaf
            for index, item in enumerate(value)
            for leaf in _string_leaves(item, (*prefix, index))
        ]
    return []


def _poisoned(body: dict[str, Any], path: tuple[str | int, ...]) -> dict[str, Any]:
    """A copy of ``body`` with a NUL inside the string at ``path``."""
    poisoned = copy.deepcopy(body)
    holder: Any = poisoned
    for part in path[:-1]:
        holder = holder[part]
    original: str = holder[path[-1]]
    holder[path[-1]] = f"{original[:1]}{NUL}{original[1:]}"
    return poisoned


def _json_body_operations() -> dict[tuple[str, str], dict[str, Any]]:
    """(method, path) -> request schema, for every operation that takes a JSON body."""
    found: dict[tuple[str, str], dict[str, Any]] = {}
    for path, operations in OPENAPI["paths"].items():
        for method in HTTP_METHODS:
            content = operations.get(method, {}).get("requestBody", {}).get("content", {})
            if "application/json" in content:
                found[(method, path.removeprefix(API_PREFIX))] = content["application/json"][
                    "schema"
                ]
    return found


def _text_query_parameters() -> list[tuple[str, str]]:
    """(path, name) of every query parameter that accepts a string."""
    found = []
    for path, operations in OPENAPI["paths"].items():
        for parameter in operations.get("get", {}).get("parameters", []):
            if parameter["in"] == "query" and _string_paths(parameter["schema"]):
                found.append((path.removeprefix(API_PREFIX), parameter["name"]))
    return found


@dataclass(frozen=True, slots=True)
class World:
    """Rows that give every path parameter of every route something real to point at."""

    client: TestClient
    admin: User
    other: User
    project: Project
    criterion: Criterion
    # An assignment the client holds, in a second project where they are a reviewer.
    assignment: Assignment
    review_criterion: Criterion

    def path(self, template: str) -> str:
        return API_PREFIX + template.format(
            pid=self.project.id,
            uid=self.other.id,
            user_id=self.other.id,
            cid=self.criterion.id,
            iid=1,
            aid=self.assignment.id,
        )


@pytest.fixture
def world(
    db: Session,
    make_user: UserFactory,
    make_project: ProjectFactory,
    as_user: ClientFactory,
    clock: FakeClock,
) -> World:
    admin = make_user(is_admin=True)
    other = make_user()
    project = make_project(admin, reviewers=(other,))
    criterion = add_criterion(db, project)
    add_items(db, project, admin, 2)

    reviewed = make_project(other, status="active", reviewers=(admin,))
    review_criterion = add_criterion(db, reviewed)
    (item,) = add_items(db, reviewed, other, 1, slots_taken=1)
    assignment = Assignment(
        item_id=item.id,
        project_id=reviewed.id,
        reviewer_id=admin.id,
        status="claimed",
        claimed_at=clock(),
        lease_expires_at=clock() + timedelta(hours=1),
    )
    db.add(assignment)
    db.commit()
    return World(as_user(admin), admin, other, project, criterion, assignment, review_criterion)


def test_every_json_body_is_swept() -> None:
    """The examples cover every JSON endpoint and every string field of each request schema."""
    operations = _json_body_operations()
    assert set(VALID_BODIES) == set(operations)
    for operation, schema in operations.items():
        present = {_schema_path(leaf) for leaf in _string_leaves(VALID_BODIES[operation])}
        assert _string_paths(schema) == present, operation


@pytest.mark.parametrize("operation", sorted(VALID_BODIES), ids=" ".join)
def test_nul_in_any_string_of_a_json_body_never_reaches_the_database(
    operation: tuple[str, str], world: World, make_user: UserFactory
) -> None:
    method, template = operation
    # The members endpoint needs someone who is not a member yet; login needs a real account.
    email = make_user().email
    body = json.loads(
        json.dumps(VALID_BODIES[operation])
        .replace("{email}", email)
        .replace("{review_cid}", str(world.review_criterion.id))
    )
    leaves = _string_leaves(body)
    assert leaves

    for leaf in leaves:
        response = world.client.request(method, world.path(template), json=_poisoned(body, leaf))
        if operation == ("post", "/auth/login"):
            # A NUL in a credential is a wrong credential, not a hint about the request's shape.
            assert (response.status_code, error_code(response)) == (401, "invalid_credentials")
            continue
        assert (response.status_code, error_code(response)) == (422, "validation_failed"), leaf
        fields = [detail["field"] for detail in response.json()["error"]["details"]]
        assert ".".join(str(part) for part in leaf) in fields, (leaf, fields)

    # The same body without the NUL is accepted, so the 422s above were about the NUL alone.
    response = world.client.request(method, world.path(template), json=body)
    assert response.is_success, response.text


def test_there_are_text_query_parameters_to_sweep() -> None:
    assert {("/users", "q"), ("/projects/{pid}/items", "q")} <= set(_text_query_parameters())


@pytest.mark.parametrize(("template", "name"), _text_query_parameters())
def test_nul_in_any_text_query_parameter_never_reaches_the_database(
    template: str, name: str, world: World
) -> None:
    assert world.client.get(world.path(template)).status_code == 200

    response = world.client.get(world.path(template), params={name: f"a{NUL}b"})

    if name == "cursor":
        assert (response.status_code, error_code(response)) == (400, "invalid_cursor")
    else:
        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [name]


def _import_line(**changes: Any) -> dict[str, Any]:
    return {
        "external_id": "x-1",
        "prompt": "A prompt.",
        "response": "A response.",
        "model_label": "model-a",
        "metadata": {"source": "batch"},
        **changes,
    }


@pytest.mark.parametrize(
    ("line", "field"),
    [
        (_import_line(external_id=f"x{NUL}1"), "external_id"),
        (_import_line(prompt=f"a{NUL}b"), "prompt"),
        (_import_line(response=f"a{NUL}b"), "response"),
        (_import_line(model_label=f"a{NUL}b"), "model_label"),
        (_import_line(metadata={"source": f"a{NUL}b"}), "metadata"),
        (_import_line(metadata={f"so{NUL}urce": "batch"}), "metadata"),
        (_import_line(metadata={"deep": [{"er": f"a{NUL}b"}]}), "metadata"),
    ],
)
def test_nul_in_an_import_line_rejects_that_line(
    line: dict[str, Any], field: str, world: World
) -> None:
    response = world.client.post(
        world.path("/projects/{pid}/imports"),
        files={"file": ("items.jsonl", json.dumps(line).encode(), "application/x-ndjson")},
    )

    assert response.status_code == 422
    assert [(error["line"], error["field"]) for error in response.json()["errors"]] == [(1, field)]


def test_nul_in_the_upload_filename_is_dropped(world: World) -> None:
    response = world.client.post(
        world.path("/projects/{pid}/imports"),
        files={
            "file": (
                f"it{NUL}ems.jsonl",
                json.dumps(_import_line()).encode(),
                "application/x-ndjson",
            )
        },
    )
    assert response.status_code == 201

    history = world.client.get(world.path("/projects/{pid}/imports")).json()
    assert NUL not in history["items"][0]["filename"]


class TestLastLineOfDefence:
    """A NUL that slips past validation is still a 422 for the caller, and is logged."""

    @pytest.fixture
    def probe(self, app: FastAPI, db: Session) -> Iterator[None]:
        @app.get("/probe/unvalidated")
        def unvalidated(value: str) -> None:
            db.execute(text("SELECT CAST(:value AS text)"), {"value": value})

        @app.get("/probe/other-data-error")
        def other_data_error() -> None:
            db.execute(text("SELECT 1 / 0"))

        yield
        db.rollback()

    @pytest.mark.usefixtures("probe")
    def test_unvalidated_nul_is_422_and_logged(
        self, client: TestClient, caplog: pytest.LogCaptureFixture
    ) -> None:
        with caplog.at_level(logging.WARNING, logger="app.errors"):
            response = client.get("/probe/unvalidated", params={"value": f"a{NUL}b"})

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        assert "NUL character passed request validation" in caplog.text

    @pytest.mark.usefixtures("probe")
    def test_any_other_data_error_is_still_a_server_fault(self, client: TestClient) -> None:
        response = client.get("/probe/other-data-error")

        assert (response.status_code, error_code(response)) == (500, "internal_error")
        assert response.json()["error"]["request_id"]
