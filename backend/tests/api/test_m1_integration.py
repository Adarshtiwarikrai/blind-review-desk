"""Milestone 1 integration check: the API as the web app actually calls it.

The frontend was built against MSW mocks of docs/SPEC.md section 3.4 and the backend against the
spec itself. These tests replay the exact requests `frontend/src/api/hooks/*` sends and pin the
response shapes its types, hooks and pages read, so a change on either side that breaks the
other fails here. Defects found by the M1 integration pass are asserted with their correct
behaviour and marked ``xfail(strict=True)`` with their id from
``_specs/kappa-desk-M1-test-report.md``; each flips to a failure (remove the marker) when fixed.
"""

import base64
import json
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.models import Project, User
from tests.conftest import (
    PASSWORD,
    ClientFactory,
    ProjectFactory,
    UserFactory,
    add_items,
    error_code,
)

API = "/api/v1"

# Keys the frontend reads (frontend/src/api/types.ts and the shapes declared beside its hooks).
# The backend may send more (it does: `prompt_preview`, `uploaded_by`), never fewer.
USER_KEYS = {"id", "email", "display_name", "is_admin"}
PROJECT_KEYS = {
    "id",
    "name",
    "description",
    "status",
    "reviews_per_item",
    "lease_minutes",
    "adjudication_threshold",
    "blind_model_labels",
    "my_role",
    "item_counts",
    "created_at",
}
CRITERION_KEYS = {
    "id",
    "position",
    "key",
    "title",
    "description",
    "kind",
    "scale_min",
    "scale_max",
    "labels",
    "weight",
    "rationale_required",
}
MEMBER_KEYS = {"user_id", "email", "display_name", "role", "added_at"}
REPORT_KEYS = {"batch_id", "total_lines", "accepted", "rejected", "errors"}
BATCH_KEYS = {"id", "filename", "total_lines", "accepted", "rejected", "created_at"}
ITEM_KEYS = {
    "id",
    "external_id",
    "model_label",
    "status",
    "priority",
    "reviews_needed",
    "submitted_count",
    "disagreement",
    "created_at",
}


def criterion_input(key: str, **changes: Any) -> dict[str, Any]:
    """A criterion exactly as `toCriterionInput` builds it: no `id`, no `position`."""
    return {
        "key": key,
        "title": key.title(),
        "description": "",
        "weight": 1,
        "rationale_required": False,
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        "labels": [],
        **changes,
    }


def import_line(external_id: str, **changes: Any) -> str:
    return json.dumps(
        {
            "external_id": external_id,
            "prompt": f"Prompt {external_id}",
            "response": f"Response {external_id}",
            "model_label": "model-a",
            **changes,
        }
    )


def upload(client: TestClient, project_id: int, lines: list[str], mode: str) -> Any:
    """`uploadImport`: multipart field `file`, the mode always in the query string."""
    return client.post(
        f"{API}/projects/{project_id}/imports",
        params={"mode": mode},
        files={"file": ("items.jsonl", "\n".join(lines).encode(), "application/x-ndjson")},
    )


def int_cursor(value: int) -> str:
    return base64.urlsafe_b64encode(json.dumps([value]).encode()).rstrip(b"=").decode()


class TestOwnerJourneyAsTheWebAppSendsIt:
    """Login -> create project -> rubric -> publish -> import -> items -> members -> archive."""

    def test_every_request_and_response_shape_of_the_milestone_1_flow(
        self, api: TestClient, make_user: UserFactory
    ) -> None:
        owner = make_user(email="olivia@example.test", display_name="Olivia Owner")
        rita = make_user(email="rita@example.test", display_name="Rita Reviewer")

        # useLogin: POST the credentials, then GET /auth/me with the cookie that was set.
        login = api.post(f"{API}/auth/login", json={"email": owner.email, "password": PASSWORD})
        assert login.status_code == 200
        assert set(login.json()) == USER_KEYS
        me = api.get(f"{API}/auth/me")
        assert me.status_code == 200
        assert set(me.json()) == USER_KEYS | {"memberships"}
        assert me.json()["memberships"] == []

        # useCreateProject sends only name and description; the rest are server defaults.
        created = api.post(f"{API}/projects", json={"name": "Reply tone", "description": ""})
        assert created.status_code == 201
        project = created.json()
        assert set(project) == PROJECT_KEYS
        assert project["status"] == "draft"
        assert project["my_role"] == "owner"
        assert project["item_counts"] == {"open": 0, "needs_adjudication": 0, "resolved": 0}
        assert isinstance(project["adjudication_threshold"], float)
        pid = project["id"]

        # CreateProjectDialog puts any 409 on the name field and shows `error.message`.
        duplicate = api.post(f"{API}/projects", json={"name": "Reply tone", "description": ""})
        assert duplicate.status_code == 409
        assert error_code(duplicate) == "project_name_taken"
        assert duplicate.json()["error"]["message"]

        # PublishRubric relies on 409 `rubric_empty` being shown inside its dialog.
        assert error_code(api.post(f"{API}/projects/{pid}/publish")) == "rubric_empty"

        # useReplaceCriteria: `{criteria: [...]}`; `unwrapList` then reads `{items}`.
        rubric = [
            criterion_input("clarity", labels=[{"value": 1, "label": "Poor"}]),
            criterion_input(
                "verdict",
                kind="nominal",
                scale_min=0,
                scale_max=1,
                labels=[{"value": 0, "label": "Good"}, {"value": 1, "label": "Bad"}],
                weight=2.5,
            ),
        ]
        saved = api.put(f"{API}/projects/{pid}/criteria", json={"criteria": rubric})
        assert saved.status_code == 200
        assert set(saved.json()) == {"items"}
        criteria = saved.json()["items"]
        assert [set(criterion) for criterion in criteria] == [CRITERION_KEYS, CRITERION_KEYS]
        assert [(c["position"], c["key"], c["weight"]) for c in criteria] == [
            (1, "clarity", 1.0),
            (2, "verdict", 2.5),
        ]
        assert api.get(f"{API}/projects/{pid}/criteria").json() == saved.json()

        # `formFieldFor` maps `criteria.N.field` onto the form; a duplicate key marks both rows.
        clash = api.put(
            f"{API}/projects/{pid}/criteria",
            json={"criteria": [criterion_input("same"), criterion_input("same")]},
        )
        assert clash.status_code == 422
        assert [detail["field"] for detail in clash.json()["error"]["details"]] == [
            "criteria.0.key",
            "criteria.1.key",
        ]

        published = api.post(f"{API}/projects/{pid}/publish")
        assert published.status_code == 200
        assert set(published.json()) == PROJECT_KEYS
        assert published.json()["status"] == "active"
        frozen = api.put(f"{API}/projects/{pid}/criteria", json={"criteria": rubric})
        assert (frozen.status_code, error_code(frozen)) == (409, "rubric_frozen")

        # Strict import with bad lines: `isImportReport(error.body)` needs the report at the
        # top level, and `toApiError` needs the envelope beside it.
        lines = [import_line("a-1"), "{not json", import_line("a-3", prompt="")]
        rejected = upload(api, pid, lines, "strict")
        assert rejected.status_code == 422
        body = rejected.json()
        assert set(body) == REPORT_KEYS | {"error"}
        assert (body["batch_id"], body["total_lines"], body["accepted"], body["rejected"]) == (
            None,
            3,
            0,
            2,
        )
        assert [(error["line"], error["field"]) for error in body["errors"]] == [
            (2, "line"),
            (3, "prompt"),
        ]
        assert body["error"]["code"] == "validation_failed"

        stored = upload(api, pid, lines, "skip_invalid")
        assert stored.status_code == 201
        assert set(stored.json()) == REPORT_KEYS
        assert (stored.json()["accepted"], stored.json()["rejected"]) == (1, 2)
        assert isinstance(stored.json()["batch_id"], int)

        # useImports / useItems: no `limit` is sent, `cursor` only from the second page on.
        history = api.get(f"{API}/projects/{pid}/imports")
        assert set(history.json()) == {"items", "next_cursor"}
        assert set(history.json()["items"][0]) >= BATCH_KEYS
        items = api.get(
            f"{API}/projects/{pid}/items",
            params={"status": "open", "model_label": "model-a", "q": "a-"},
        )
        assert items.status_code == 200
        assert items.json()["next_cursor"] is None
        assert [set(row) >= ITEM_KEYS for row in items.json()["items"]] == [True]
        assert api.get(f"{API}/projects/{pid}").json()["item_counts"]["open"] == 1

        # Members: list is `{items}`, add answers 201 with the member, removal answers 204.
        members = api.get(f"{API}/projects/{pid}/members")
        assert set(members.json()) == {"items"}
        assert [set(member) for member in members.json()["items"]] == [MEMBER_KEYS]
        added = api.post(
            f"{API}/projects/{pid}/members", json={"email": rita.email, "role": "reviewer"}
        )
        assert added.status_code == 201
        assert set(added.json()) == MEMBER_KEYS
        again = api.post(
            f"{API}/projects/{pid}/members", json={"email": rita.email, "role": "reviewer"}
        )
        assert error_code(again) == "already_member"
        unknown = api.post(
            f"{API}/projects/{pid}/members", json={"email": "nobody@example.test", "role": "owner"}
        )
        assert (unknown.status_code, error_code(unknown)) == (404, "user_not_found")
        changed = api.patch(f"{API}/projects/{pid}/members/{rita.id}", json={"role": "adjudicator"})
        assert changed.json()["role"] == "adjudicator"
        last_owner = api.patch(
            f"{API}/projects/{pid}/members/{owner.id}", json={"role": "reviewer"}
        )
        assert (last_owner.status_code, error_code(last_owner)) == (409, "last_owner")
        removed = api.delete(f"{API}/projects/{pid}/members/{rita.id}")
        assert (removed.status_code, removed.content) == (204, b"")

        # The settings form posts every field except `reviews_per_item` once published.
        settings = {
            "name": "Reply tone",
            "description": "Edited",
            "lease_minutes": 45,
            "adjudication_threshold": 0.35,
            "blind_model_labels": False,
        }
        updated = api.patch(f"{API}/projects/{pid}", json=settings)
        assert updated.status_code == 200
        assert {key: updated.json()[key] for key in settings} == settings
        fixed = api.patch(f"{API}/projects/{pid}", json={"reviews_per_item": 3})
        assert (fixed.status_code, error_code(fixed)) == (409, "project_not_draft")

        archived = api.post(f"{API}/projects/{pid}/archive")
        assert archived.json()["status"] == "archived"
        late = upload(api, pid, [import_line("b-1")], "strict")
        assert (late.status_code, error_code(late)) == (409, "project_archived")

        # useLogout posts no body; afterwards `/auth/me` is the 401 the route guard expects.
        assert api.post(f"{API}/auth/logout").status_code == 204
        signed_out = api.get(f"{API}/auth/me")
        assert (signed_out.status_code, error_code(signed_out)) == (401, "unauthenticated")

    def test_a_session_that_ended_answers_401_on_any_route_so_the_app_can_redirect(
        self, api: TestClient, make_user: UserFactory, make_project: ProjectFactory
    ) -> None:
        owner = make_user()
        project = make_project(owner)
        api.post(f"{API}/auth/login", json={"email": owner.email, "password": PASSWORD})
        token = api.cookies.get("kd_session")
        assert api.post(f"{API}/auth/logout").status_code == 204

        # A copy of the old cookie (another tab, a stolen token) is dead on every kind of route.
        api.cookies.set("kd_session", str(token))
        for method, path in [
            ("GET", f"/projects/{project.id}"),
            ("GET", f"/projects/{project.id}/items"),
            ("PATCH", f"/projects/{project.id}"),
            ("POST", "/projects"),
        ]:
            response = api.request(method, f"{API}{path}", json={} if method != "GET" else None)
            assert (response.status_code, error_code(response)) == (401, "unauthenticated")


class TestErrorTextTheWebAppShowsVerbatim:
    """Where the UI does not branch on a code it prints `error.message`; keep it meaningful."""

    def test_too_many_lines_is_413_with_a_message_that_names_the_limit(
        self,
        make_user: UserFactory,
        make_project: ProjectFactory,
        as_user: ClientFactory,
    ) -> None:
        owner = make_user()
        project = make_project(owner)
        response = upload(
            as_user(owner), project.id, [import_line(f"x-{n}") for n in range(5001)], "strict"
        )
        assert response.status_code == 413
        # The frontend mock uses `too_many_lines` / `file_too_large`; the UI reads the message.
        assert error_code(response) == "payload_too_large"
        assert "5000 lines" in response.json()["error"]["message"]

    def test_a_file_without_lines_is_422_without_a_report_and_names_the_problem_in_details(
        self,
        make_user: UserFactory,
        make_project: ProjectFactory,
        as_user: ClientFactory,
    ) -> None:
        owner = make_user()
        project = make_project(owner)
        response = upload(as_user(owner), project.id, ["", "  ", ""], "strict")
        assert response.status_code == 422
        assert "total_lines" not in response.json()
        assert response.json()["error"]["details"] == [
            {"field": "file", "issue": "the file has no lines"}
        ]

    def test_threshold_with_four_decimals_is_a_field_error_the_settings_form_can_place(
        self,
        make_user: UserFactory,
        make_project: ProjectFactory,
        as_user: ClientFactory,
    ) -> None:
        owner = make_user()
        project = make_project(owner)
        response = as_user(owner).patch(
            f"{API}/projects/{project.id}", json={"adjudication_threshold": 0.3333}
        )
        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [
            "adjudication_threshold"
        ]


class TestTamperedInputNeverReachesTheDatabase:
    """Hostile but well-formed input must be a 4xx, never 500 `internal_error`."""

    @pytest.fixture
    def admin(self, make_user: UserFactory) -> User:
        return make_user(is_admin=True)

    @pytest.fixture
    def project(self, admin: User, make_project: ProjectFactory, db: Any) -> Project:
        project = make_project(admin, status="active")
        add_items(db, project, admin, 3)
        return project

    @pytest.mark.parametrize("value", [-5, 0, 2**63 - 1])
    def test_integer_cursor_within_bigint_is_accepted(
        self, admin: User, project: Project, as_user: ClientFactory, value: int
    ) -> None:
        response = as_user(admin).get(
            f"{API}/projects/{project.id}/items", params={"cursor": int_cursor(value)}
        )
        assert response.status_code == 200

    @pytest.mark.xfail(
        strict=True,
        reason="D1: a cursor holding an integer beyond bigint is 500 internal_error, "
        "not 400 invalid_cursor",
    )
    @pytest.mark.parametrize(
        "path", ["/projects", "/users", "/projects/{pid}/items", "/projects/{pid}/imports"]
    )
    @pytest.mark.parametrize("value", [2**63, 10**30, -(2**63) - 1])
    def test_integer_cursor_beyond_bigint_is_400_invalid_cursor(
        self, admin: User, project: Project, as_user: ClientFactory, path: str, value: int
    ) -> None:
        response = as_user(admin).get(
            f"{API}{path.format(pid=project.id)}", params={"cursor": int_cursor(value)}
        )
        assert (response.status_code, error_code(response)) == (400, "invalid_cursor")

    @pytest.mark.xfail(
        strict=True,
        reason="D2: a NUL character in a text filter reaches PostgreSQL and is 500 "
        "internal_error, not 422",
    )
    @pytest.mark.parametrize(
        ("path", "param"),
        [
            ("/projects/{pid}/items", "q"),
            ("/projects/{pid}/items", "model_label"),
            ("/users", "q"),
        ],
    )
    def test_nul_in_a_text_filter_is_422(
        self, admin: User, project: Project, as_user: ClientFactory, path: str, param: str
    ) -> None:
        response = as_user(admin).get(
            f"{API}{path.format(pid=project.id)}", params={param: "a\x00b"}
        )
        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    @pytest.mark.xfail(
        strict=True,
        reason="D2: a NUL character in the login email is 500 internal_error for an "
        "unauthenticated caller, not 401 invalid_credentials",
    )
    def test_nul_in_the_login_email_fails_like_any_wrong_email(self, api: TestClient) -> None:
        response = api.post(
            f"{API}/auth/login", json={"email": "a\x00b@example.test", "password": "whatever"}
        )
        assert (response.status_code, error_code(response)) == (401, "invalid_credentials")

    def test_nul_in_the_login_password_fails_like_any_wrong_password(
        self, api: TestClient, make_user: UserFactory
    ) -> None:
        user = make_user()
        response = api.post(f"{API}/auth/login", json={"email": user.email, "password": "a\x00b"})
        assert (response.status_code, error_code(response)) == (401, "invalid_credentials")
