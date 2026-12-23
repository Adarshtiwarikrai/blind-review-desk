"""Projects: create, list, read, edit, publish, archive, and who may do each."""

from typing import Annotated

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.deps import ProjectAccess, require_project_role
from app.models import AuditEvent, Project, User
from tests.conftest import (
    ClientFactory,
    ProjectFactory,
    QueryCounter,
    UserFactory,
    add_criterion,
    add_items,
    error_code,
)

PROJECTS = "/api/v1/projects"


@pytest.fixture
def owner(make_user: UserFactory) -> User:
    return make_user(display_name="Olivia Owner")


@pytest.fixture
def reviewer(make_user: UserFactory) -> User:
    return make_user(display_name="Rita Reviewer")


@pytest.fixture
def adjudicator(make_user: UserFactory) -> User:
    return make_user(display_name="Adele Adjudicator")


@pytest.fixture
def outsider(make_user: UserFactory) -> User:
    return make_user(display_name="Someone Else")


@pytest.fixture
def admin(make_user: UserFactory) -> User:
    return make_user(display_name="Ada Admin", is_admin=True)


@pytest.fixture
def project(
    make_project: ProjectFactory, owner: User, reviewer: User, adjudicator: User
) -> Project:
    return make_project(
        owner, name="Summarisation quality", reviewers=(reviewer,), adjudicators=(adjudicator,)
    )


def test_every_route_requires_a_session(api: TestClient) -> None:
    responses = [
        api.get(PROJECTS),
        api.post(PROJECTS, json={"name": "New project"}),
        api.get(f"{PROJECTS}/1"),
        api.patch(f"{PROJECTS}/1", json={"name": "Renamed"}),
        api.post(f"{PROJECTS}/1/publish"),
        api.post(f"{PROJECTS}/1/archive"),
    ]

    assert [response.status_code for response in responses] == [401] * 6


class TestCreate:
    def test_creates_a_draft_owned_by_the_caller(self, as_user: ClientFactory, owner: User) -> None:
        client = as_user(owner)

        response = client.post(PROJECTS, json={"name": "  Tone review  "})

        assert response.status_code == 201
        body = response.json()
        assert body == {
            "id": body["id"],
            "name": "Tone review",
            "description": "",
            "status": "draft",
            "reviews_per_item": 2,
            "lease_minutes": 30,
            "adjudication_threshold": 0.25,
            "blind_model_labels": True,
            "my_role": "owner",
            "item_counts": {"open": 0, "needs_adjudication": 0, "resolved": 0},
            "created_at": body["created_at"],
        }
        assert body["created_at"].endswith("Z")
        me = client.get("/api/v1/auth/me").json()
        assert me["memberships"] == [{"project_id": body["id"], "role": "owner"}]

    def test_accepts_every_setting(self, as_user: ClientFactory, owner: User) -> None:
        settings = {
            "name": "Custom",
            "description": "Line one\nLine two",
            "reviews_per_item": 3,
            "lease_minutes": 45,
            "adjudication_threshold": 0.125,
            "blind_model_labels": False,
        }

        response = as_user(owner).post(PROJECTS, json=settings)

        assert response.status_code == 201
        assert {key: response.json()[key] for key in settings} == settings

    def test_duplicate_name_is_409(
        self, as_user: ClientFactory, owner: User, project: Project
    ) -> None:
        client = as_user(owner)

        response = client.post(PROJECTS, json={"name": project.name})

        assert response.status_code == 409
        assert error_code(response) == "project_name_taken"
        assert client.get(PROJECTS).status_code == 200

    @pytest.mark.parametrize(
        ("change", "field"),
        [
            ({"name": "ab"}, "name"),
            ({"name": "x" * 81}, "name"),
            ({"name": None}, "name"),
            ({"description": "x" * 2001}, "description"),
            ({"reviews_per_item": 0}, "reviews_per_item"),
            ({"reviews_per_item": 6}, "reviews_per_item"),
            ({"lease_minutes": 4}, "lease_minutes"),
            ({"lease_minutes": 241}, "lease_minutes"),
            ({"adjudication_threshold": -0.1}, "adjudication_threshold"),
            ({"adjudication_threshold": 1.001}, "adjudication_threshold"),
            ({"adjudication_threshold": 0.3333}, "adjudication_threshold"),
            ({"blind_model_labels": "sometimes"}, "blind_model_labels"),
            ({"status": "active"}, "status"),
        ],
    )
    def test_invalid_input_is_422_naming_the_field(
        self, as_user: ClientFactory, owner: User, change: dict[str, object], field: str
    ) -> None:
        response = as_user(owner).post(PROJECTS, json={"name": "Valid name", **change})

        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [field]


class TestList:
    def test_a_user_without_projects_gets_an_empty_page(
        self, as_user: ClientFactory, outsider: User, project: Project
    ) -> None:
        response = as_user(outsider).get(PROJECTS)

        assert response.status_code == 200
        assert response.json() == {"items": [], "next_cursor": None}

    def test_shows_only_the_callers_projects_newest_first_with_their_role(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        reviewer: User,
        outsider: User,
    ) -> None:
        first = make_project(owner, reviewers=(reviewer,))
        make_project(outsider)
        third = make_project(reviewer)

        response = as_user(reviewer).get(PROJECTS)

        assert response.status_code == 200
        body = response.json()
        assert [(item["id"], item["my_role"]) for item in body["items"]] == [
            (third.id, "owner"),
            (first.id, "reviewer"),
        ]
        assert body["next_cursor"] is None

    def test_admin_sees_every_project_with_a_null_role_where_not_a_member(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        admin: User,
    ) -> None:
        foreign = make_project(owner)
        own = make_project(admin)

        items = as_user(admin).get(PROJECTS).json()["items"]

        assert [(item["id"], item["my_role"]) for item in items] == [
            (own.id, "owner"),
            (foreign.id, None),
        ]

    def test_filters_by_status(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User
    ) -> None:
        make_project(owner, status="draft")
        active = make_project(owner, status="active")
        make_project(owner, status="archived")

        response = as_user(owner).get(PROJECTS, params={"status": "active"})

        assert [item["id"] for item in response.json()["items"]] == [active.id]

    def test_unknown_status_is_422(self, as_user: ClientFactory, owner: User) -> None:
        response = as_user(owner).get(PROJECTS, params={"status": "deleted"})

        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["field"] == "status"

    def test_cursor_walk_returns_each_project_once(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User
    ) -> None:
        expected = [make_project(owner).id for _ in range(5)][::-1]
        client = as_user(owner)

        seen: list[int] = []
        cursor: str | None = None
        while True:
            params: dict[str, str | int] = {"limit": 2}
            if cursor:
                params["cursor"] = cursor
            page = client.get(PROJECTS, params=params).json()
            seen += [item["id"] for item in page["items"]]
            cursor = page["next_cursor"]
            if cursor is None:
                break

        assert seen == expected

    def test_bad_cursor_is_400(self, as_user: ClientFactory, owner: User) -> None:
        response = as_user(owner).get(PROJECTS, params={"cursor": "%%%"})

        assert response.status_code == 400
        assert error_code(response) == "invalid_cursor"

    def test_item_counts_are_per_project(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        db: Session,
    ) -> None:
        busy = make_project(owner)
        empty = make_project(owner)
        add_items(db, busy, owner, 3)
        add_items(db, busy, owner, 2, status="resolved")
        add_items(db, busy, owner, 1, status="needs_adjudication")

        items = as_user(owner).get(PROJECTS).json()["items"]

        assert {item["id"]: item["item_counts"] for item in items} == {
            busy.id: {"open": 3, "needs_adjudication": 1, "resolved": 2},
            empty.id: {"open": 0, "needs_adjudication": 0, "resolved": 0},
        }

    def test_a_page_costs_the_same_number_of_queries_whatever_its_size(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        for _ in range(6):
            add_items(db, make_project(owner), owner, 2)
        client = as_user(owner)

        queries.reset()
        assert len(client.get(PROJECTS, params={"limit": 1}).json()["items"]) == 1
        one = queries.count
        queries.reset()
        assert len(client.get(PROJECTS, params={"limit": 6}).json()["items"]) == 6

        # Session lookup, the page with roles, and one grouped count for all its projects.
        assert queries.count == one == 3


class TestRead:
    @pytest.mark.parametrize("role", ["owner", "reviewer", "adjudicator"])
    def test_any_member_reads_the_project_and_sees_their_role(
        self, as_user: ClientFactory, project: Project, role: str, request: pytest.FixtureRequest
    ) -> None:
        member: User = request.getfixturevalue(role)

        response = as_user(member).get(f"{PROJECTS}/{project.id}")

        assert response.status_code == 200
        assert response.json()["name"] == "Summarisation quality"
        assert response.json()["my_role"] == role

    def test_non_member_gets_404_like_a_missing_project(
        self, as_user: ClientFactory, project: Project, outsider: User
    ) -> None:
        client = as_user(outsider)

        hidden = client.get(f"{PROJECTS}/{project.id}")
        missing = client.get(f"{PROJECTS}/999999")

        assert hidden.status_code == missing.status_code == 404
        assert hidden.json() == missing.json()
        assert project.name not in hidden.text

    def test_admin_reads_any_project(
        self, as_user: ClientFactory, project: Project, admin: User, owner: User, db: Session
    ) -> None:
        add_items(db, project, owner, 4)

        response = as_user(admin).get(f"{PROJECTS}/{project.id}")

        assert response.status_code == 200
        assert response.json()["my_role"] is None
        assert response.json()["item_counts"]["open"] == 4

    @pytest.mark.parametrize("pid", ["0", "-1", "abc", str(2**63)])
    def test_impossible_id_is_422(self, as_user: ClientFactory, owner: User, pid: str) -> None:
        assert as_user(owner).get(f"{PROJECTS}/{pid}").status_code == 422


class TestUpdate:
    def test_owner_edits_name_description_and_settings(
        self, as_user: ClientFactory, project: Project, owner: User
    ) -> None:
        changes = {
            "name": "Renamed",
            "description": "New description",
            "reviews_per_item": 3,
            "lease_minutes": 60,
            "adjudication_threshold": 0.4,
            "blind_model_labels": False,
        }

        response = as_user(owner).patch(f"{PROJECTS}/{project.id}", json=changes)

        assert response.status_code == 200
        assert {key: response.json()[key] for key in changes} == changes
        assert response.json()["my_role"] == "owner"

    @pytest.mark.parametrize("role", ["reviewer", "adjudicator"])
    def test_other_members_get_403(
        self, as_user: ClientFactory, project: Project, role: str, request: pytest.FixtureRequest
    ) -> None:
        member: User = request.getfixturevalue(role)

        response = as_user(member).patch(f"{PROJECTS}/{project.id}", json={"name": "Hijacked"})

        assert response.status_code == 403
        assert error_code(response) == "forbidden"

    def test_non_member_gets_404_and_changes_nothing(
        self, as_user: ClientFactory, project: Project, outsider: User, db: Session
    ) -> None:
        response = as_user(outsider).patch(f"{PROJECTS}/{project.id}", json={"name": "Hijacked"})

        assert response.status_code == 404
        db.refresh(project)
        assert project.name == "Summarisation quality"

    def test_admin_may_edit_because_owners_may(
        self, as_user: ClientFactory, project: Project, admin: User
    ) -> None:
        response = as_user(admin).patch(f"{PROJECTS}/{project.id}", json={"lease_minutes": 90})

        assert response.status_code == 200
        assert response.json()["lease_minutes"] == 90

    def test_reviews_per_item_is_fixed_once_published(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User
    ) -> None:
        active = make_project(owner, status="active")
        client = as_user(owner)

        changed = client.patch(f"{PROJECTS}/{active.id}", json={"reviews_per_item": 3})
        unchanged = client.patch(
            f"{PROJECTS}/{active.id}", json={"reviews_per_item": 2, "lease_minutes": 20}
        )

        assert changed.status_code == 409
        assert error_code(changed) == "project_not_draft"
        assert unchanged.status_code == 200
        assert unchanged.json()["lease_minutes"] == 20

    def test_name_of_another_project_is_409(
        self, as_user: ClientFactory, make_project: ProjectFactory, project: Project, owner: User
    ) -> None:
        other = make_project(owner, name="Taken")

        response = as_user(owner).patch(f"{PROJECTS}/{project.id}", json={"name": other.name})

        assert response.status_code == 409
        assert error_code(response) == "project_name_taken"

    @pytest.mark.parametrize(
        "body", [{}, {"name": "ab"}, {"status": "active"}, {"lease_minutes": 1000}]
    )
    def test_invalid_input_is_422(
        self, as_user: ClientFactory, project: Project, owner: User, body: dict[str, object]
    ) -> None:
        response = as_user(owner).patch(f"{PROJECTS}/{project.id}", json=body)

        assert response.status_code == 422
        assert error_code(response) == "validation_failed"


class TestPublish:
    def test_needs_at_least_one_criterion(
        self, as_user: ClientFactory, project: Project, owner: User
    ) -> None:
        response = as_user(owner).post(f"{PROJECTS}/{project.id}/publish")

        assert response.status_code == 409
        assert error_code(response) == "rubric_empty"

    def test_moves_a_draft_to_active_and_records_it(
        self, as_user: ClientFactory, project: Project, owner: User, db: Session
    ) -> None:
        add_criterion(db, project)

        response = as_user(owner).post(f"{PROJECTS}/{project.id}/publish")

        assert response.status_code == 200
        assert response.json()["status"] == "active"
        event = db.execute(select(AuditEvent)).scalar_one()
        assert (event.project_id, event.actor_id, event.action, event.entity, event.entity_id) == (
            project.id,
            owner.id,
            "project.published",
            "project",
            project.id,
        )

    def test_publishing_twice_is_409(
        self, as_user: ClientFactory, project: Project, owner: User, db: Session
    ) -> None:
        add_criterion(db, project)
        client = as_user(owner)
        client.post(f"{PROJECTS}/{project.id}/publish")

        response = client.post(f"{PROJECTS}/{project.id}/publish")

        assert response.status_code == 409
        assert error_code(response) == "project_not_draft"
        assert len(db.execute(select(AuditEvent)).all()) == 1

    def test_reviewer_gets_403_and_outsider_404(
        self,
        as_user: ClientFactory,
        project: Project,
        reviewer: User,
        outsider: User,
        db: Session,
    ) -> None:
        add_criterion(db, project)

        assert as_user(reviewer).post(f"{PROJECTS}/{project.id}/publish").status_code == 403
        assert as_user(outsider).post(f"{PROJECTS}/{project.id}/publish").status_code == 404
        db.refresh(project)
        assert project.status == "draft"


class TestArchive:
    def test_moves_an_active_project_to_archived_and_records_it(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, db: Session
    ) -> None:
        active = make_project(owner, status="active")

        response = as_user(owner).post(f"{PROJECTS}/{active.id}/archive")

        assert response.status_code == 200
        assert response.json()["status"] == "archived"
        assert db.execute(select(AuditEvent.action)).scalar_one() == "project.archived"

    @pytest.mark.parametrize("status", ["draft", "archived"])
    def test_only_an_active_project_can_be_archived(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, status: str
    ) -> None:
        other = make_project(owner, status=status)

        response = as_user(owner).post(f"{PROJECTS}/{other.id}/archive")

        assert response.status_code == 409
        assert error_code(response) == "project_not_active"

    def test_reviewer_gets_403(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, reviewer: User
    ) -> None:
        active = make_project(owner, status="active", reviewers=(reviewer,))

        assert as_user(reviewer).post(f"{PROJECTS}/{active.id}/archive").status_code == 403


class TestAdminIsReadOnlyOutsideOwnerRoutes:
    """Admins pass every project read, and writes only where owners may write."""

    @pytest.fixture(autouse=True)
    def reviewer_routes(self, app: FastAPI) -> None:
        reviewer_only = Depends(require_project_role("reviewer"))

        @app.get("/probe/projects/{pid}/queue")
        def read(access: Annotated[ProjectAccess, reviewer_only]) -> dict[str, str | None]:
            return {"role": access.role}

        @app.post("/probe/projects/{pid}/claim")
        def write(access: Annotated[ProjectAccess, reviewer_only]) -> dict[str, str | None]:
            return {"role": access.role}

    def test_admin_reads_but_cannot_write(
        self, as_user: ClientFactory, project: Project, admin: User
    ) -> None:
        client = as_user(admin)

        assert client.get(f"/probe/projects/{project.id}/queue").json() == {"role": None}
        assert client.post(f"/probe/projects/{project.id}/claim").status_code == 403

    def test_the_role_itself_passes_both_and_other_roles_neither(
        self, as_user: ClientFactory, project: Project, reviewer: User, owner: User
    ) -> None:
        allowed = as_user(reviewer)
        denied = as_user(owner)

        assert allowed.get(f"/probe/projects/{project.id}/queue").status_code == 200
        assert allowed.post(f"/probe/projects/{project.id}/claim").status_code == 200
        assert denied.get(f"/probe/projects/{project.id}/queue").status_code == 403
        assert denied.post(f"/probe/projects/{project.id}/claim").status_code == 403
