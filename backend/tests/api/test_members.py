"""Project members: list, add by email, change role, remove; the last owner is protected."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditEvent, Project, ProjectMember, User
from tests.conftest import ClientFactory, ProjectFactory, UserFactory, error_code


def members_url(project: Project, user: User | None = None) -> str:
    base = f"/api/v1/projects/{project.id}/members"
    return base if user is None else f"{base}/{user.id}"


@pytest.fixture
def owner(make_user: UserFactory) -> User:
    return make_user(email="olivia@example.test", display_name="Olivia Owner")


@pytest.fixture
def reviewer(make_user: UserFactory) -> User:
    return make_user(email="rita@example.test", display_name="Rita Reviewer")


@pytest.fixture
def newcomer(make_user: UserFactory) -> User:
    return make_user(email="noor@example.test", display_name="Noor Newcomer")


@pytest.fixture
def project(make_project: ProjectFactory, owner: User, reviewer: User) -> Project:
    return make_project(owner, reviewers=(reviewer,))


@pytest.fixture
def owner_client(as_user: ClientFactory, owner: User) -> TestClient:
    return as_user(owner)


def roles(db: Session, project: Project) -> dict[int, str]:
    rows = db.execute(
        select(ProjectMember.user_id, ProjectMember.role).where(
            ProjectMember.project_id == project.id
        )
    )
    return {row.user_id: row.role for row in rows}


def audit_actions(db: Session) -> list[tuple[str, int, dict[str, object]]]:
    rows = db.execute(select(AuditEvent).order_by(AuditEvent.id)).scalars()
    return [(event.action, event.entity_id, event.data) for event in rows]


class TestAccessControl:
    def test_signed_out_is_401(self, api: TestClient, project: Project, reviewer: User) -> None:
        responses = [
            api.get(members_url(project)),
            api.post(members_url(project), json={"email": "x@example.test", "role": "reviewer"}),
            api.patch(members_url(project, reviewer), json={"role": "owner"}),
            api.delete(members_url(project, reviewer)),
        ]

        assert [response.status_code for response in responses] == [401] * 4

    def test_non_member_gets_404_everywhere(
        self,
        as_user: ClientFactory,
        project: Project,
        reviewer: User,
        newcomer: User,
        db: Session,
    ) -> None:
        client = as_user(newcomer)

        responses = [
            client.get(members_url(project)),
            client.post(members_url(project), json={"email": newcomer.email, "role": "owner"}),
            client.patch(members_url(project, reviewer), json={"role": "owner"}),
            client.delete(members_url(project, reviewer)),
        ]

        assert [response.status_code for response in responses] == [404] * 4
        assert roles(db, project)[reviewer.id] == "reviewer"
        assert newcomer.id not in roles(db, project)

    def test_reviewer_may_list_but_not_change(
        self,
        as_user: ClientFactory,
        project: Project,
        owner: User,
        reviewer: User,
        newcomer: User,
        db: Session,
    ) -> None:
        client = as_user(reviewer)

        assert client.get(members_url(project)).status_code == 200
        writes = [
            client.post(members_url(project), json={"email": newcomer.email, "role": "reviewer"}),
            client.patch(members_url(project, reviewer), json={"role": "owner"}),
            client.delete(members_url(project, owner)),
        ]
        assert [response.status_code for response in writes] == [403] * 3
        assert roles(db, project) == {owner.id: "owner", reviewer.id: "reviewer"}

    def test_owner_of_one_project_cannot_touch_another(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        project: Project,
        reviewer: User,
        newcomer: User,
    ) -> None:
        make_project(newcomer)
        other_owner = as_user(newcomer)

        assert other_owner.get(members_url(project)).status_code == 404
        assert other_owner.delete(members_url(project, reviewer)).status_code == 404


class TestList:
    def test_lists_members_with_their_user(
        self, owner_client: TestClient, project: Project, owner: User, reviewer: User
    ) -> None:
        response = owner_client.get(members_url(project))

        assert response.status_code == 200
        body = response.json()
        assert body["next_cursor"] is None
        assert [
            {key: item[key] for key in ("user_id", "email", "display_name", "role")}
            for item in body["items"]
        ] == [
            {
                "user_id": owner.id,
                "email": "olivia@example.test",
                "display_name": "Olivia Owner",
                "role": "owner",
            },
            {
                "user_id": reviewer.id,
                "email": "rita@example.test",
                "display_name": "Rita Reviewer",
                "role": "reviewer",
            },
        ]
        assert all(item["added_at"].endswith("Z") for item in body["items"])

    def test_pages_by_cursor(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        make_user: UserFactory,
        owner: User,
    ) -> None:
        reviewers = tuple(make_user() for _ in range(4))
        big = make_project(owner, reviewers=reviewers)
        client = as_user(owner)

        first = client.get(members_url(big), params={"limit": 3}).json()
        second = client.get(
            members_url(big), params={"limit": 3, "cursor": first["next_cursor"]}
        ).json()

        seen = [item["user_id"] for item in first["items"] + second["items"]]
        assert seen == sorted([owner.id, *(user.id for user in reviewers)])
        assert second["next_cursor"] is None

    def test_bad_cursor_is_400(self, owner_client: TestClient, project: Project) -> None:
        response = owner_client.get(members_url(project), params={"cursor": "nope"})

        assert response.status_code == 400
        assert error_code(response) == "invalid_cursor"


class TestAdd:
    def test_adds_an_existing_user_by_email(
        self, owner_client: TestClient, project: Project, newcomer: User, db: Session
    ) -> None:
        response = owner_client.post(
            members_url(project), json={"email": "NOOR@example.test", "role": "adjudicator"}
        )

        assert response.status_code == 201
        body = response.json()
        assert body == {
            "user_id": newcomer.id,
            "email": "noor@example.test",
            "display_name": "Noor Newcomer",
            "role": "adjudicator",
            "added_at": body["added_at"],
        }
        assert roles(db, project)[newcomer.id] == "adjudicator"
        assert audit_actions(db) == [("member.added", newcomer.id, {"role": "adjudicator"})]

    def test_unknown_email_is_404_user_not_found(
        self, owner_client: TestClient, project: Project
    ) -> None:
        response = owner_client.post(
            members_url(project), json={"email": "ghost@example.test", "role": "reviewer"}
        )

        assert response.status_code == 404
        assert error_code(response) == "user_not_found"

    def test_existing_member_is_409_already_member(
        self, owner_client: TestClient, project: Project, reviewer: User, db: Session
    ) -> None:
        response = owner_client.post(
            members_url(project), json={"email": reviewer.email, "role": "owner"}
        )

        assert response.status_code == 409
        assert error_code(response) == "already_member"
        assert roles(db, project)[reviewer.id] == "reviewer"
        assert audit_actions(db) == []

    @pytest.mark.parametrize(
        ("body", "field"),
        [
            ({"email": "noor@example.test", "role": "admin"}, "role"),
            ({"email": "noor@example.test"}, "role"),
            ({"email": "not-an-email", "role": "reviewer"}, "email"),
            ({"role": "reviewer"}, "email"),
            ({"email": "noor@example.test", "role": "reviewer", "user_id": 1}, "user_id"),
        ],
    )
    def test_invalid_input_is_422_naming_the_field(
        self, owner_client: TestClient, project: Project, body: dict[str, object], field: str
    ) -> None:
        response = owner_client.post(members_url(project), json=body)

        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [field]


class TestChangeRole:
    def test_changes_the_role_and_records_it(
        self, owner_client: TestClient, project: Project, reviewer: User, db: Session
    ) -> None:
        response = owner_client.patch(members_url(project, reviewer), json={"role": "adjudicator"})

        assert response.status_code == 200
        assert response.json()["role"] == "adjudicator"
        assert response.json()["user_id"] == reviewer.id
        assert audit_actions(db) == [
            ("member.role_changed", reviewer.id, {"from": "reviewer", "to": "adjudicator"})
        ]

    def test_setting_the_same_role_is_a_no_op(
        self, owner_client: TestClient, project: Project, reviewer: User, db: Session
    ) -> None:
        response = owner_client.patch(members_url(project, reviewer), json={"role": "reviewer"})

        assert response.status_code == 200
        assert audit_actions(db) == []

    def test_the_last_owner_cannot_be_demoted(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        response = owner_client.patch(members_url(project, owner), json={"role": "reviewer"})

        assert response.status_code == 409
        assert error_code(response) == "last_owner"
        assert roles(db, project)[owner.id] == "owner"

    def test_an_owner_can_step_down_once_there_is_another(
        self, owner_client: TestClient, project: Project, owner: User, reviewer: User
    ) -> None:
        promoted = owner_client.patch(members_url(project, reviewer), json={"role": "owner"})
        stepped_down = owner_client.patch(members_url(project, owner), json={"role": "reviewer"})

        assert promoted.status_code == stepped_down.status_code == 200
        # No longer an owner, so the next change is refused.
        again = owner_client.patch(members_url(project, reviewer), json={"role": "reviewer"})
        assert again.status_code == 403

    def test_user_who_is_not_a_member_is_404(
        self, owner_client: TestClient, project: Project, newcomer: User
    ) -> None:
        response = owner_client.patch(members_url(project, newcomer), json={"role": "owner"})

        assert response.status_code == 404
        assert error_code(response) == "not_found"

    @pytest.mark.parametrize("body", [{}, {"role": "boss"}, {"role": "owner", "email": "x@y.z"}])
    def test_invalid_input_is_422(
        self, owner_client: TestClient, project: Project, reviewer: User, body: dict[str, object]
    ) -> None:
        response = owner_client.patch(members_url(project, reviewer), json=body)

        assert response.status_code == 422


class TestRemove:
    def test_removes_the_member_who_then_loses_access(
        self,
        owner_client: TestClient,
        as_user: ClientFactory,
        project: Project,
        reviewer: User,
        db: Session,
    ) -> None:
        reviewer_client = as_user(reviewer)
        assert reviewer_client.get(f"/api/v1/projects/{project.id}").status_code == 200

        response = owner_client.delete(members_url(project, reviewer))

        assert response.status_code == 204
        assert response.content == b""
        assert reviewer.id not in roles(db, project)
        assert reviewer_client.get(f"/api/v1/projects/{project.id}").status_code == 404
        assert audit_actions(db) == [("member.removed", reviewer.id, {"role": "reviewer"})]

    def test_the_last_owner_cannot_be_removed(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        response = owner_client.delete(members_url(project, owner))

        assert response.status_code == 409
        assert error_code(response) == "last_owner"
        assert roles(db, project)[owner.id] == "owner"

    def test_an_owner_can_leave_when_another_owner_remains(
        self, owner_client: TestClient, project: Project, owner: User, reviewer: User, db: Session
    ) -> None:
        owner_client.patch(members_url(project, reviewer), json={"role": "owner"})

        response = owner_client.delete(members_url(project, owner))

        assert response.status_code == 204
        assert roles(db, project) == {reviewer.id: "owner"}

    def test_user_who_is_not_a_member_is_404(
        self, owner_client: TestClient, project: Project, newcomer: User
    ) -> None:
        assert owner_client.delete(members_url(project, newcomer)).status_code == 404

    def test_delete_without_csrf_header_is_403(
        self, owner_client: TestClient, project: Project, reviewer: User, db: Session
    ) -> None:
        response = owner_client.delete(
            members_url(project, reviewer), headers={"X-Requested-With": ""}
        )

        assert response.status_code == 403
        assert error_code(response) == "csrf_header_missing"
        assert reviewer.id in roles(db, project)
