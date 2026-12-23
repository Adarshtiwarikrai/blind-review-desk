"""The rubric: read, replace while draft, reword after publishing."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Criterion, Project, User
from tests.conftest import ClientFactory, ProjectFactory, UserFactory, add_criterion, error_code


def criteria_url(project: Project, criterion: Criterion | None = None) -> str:
    base = f"/api/v1/projects/{project.id}/criteria"
    return base if criterion is None else f"{base}/{criterion.id}"


def ordinal(key: str = "accuracy", **changes: Any) -> dict[str, Any]:
    return {
        "key": key,
        "title": key.title(),
        "kind": "ordinal",
        "scale_min": 1,
        "scale_max": 5,
        **changes,
    }


def nominal(key: str = "verdict", **changes: Any) -> dict[str, Any]:
    return {
        "key": key,
        "title": key.title(),
        "kind": "nominal",
        "scale_min": 0,
        "scale_max": 2,
        "labels": [
            {"value": 0, "label": "Faithful"},
            {"value": 1, "label": "Minor issue"},
            {"value": 2, "label": "Hallucination"},
        ],
        **changes,
    }


@pytest.fixture
def owner(make_user: UserFactory) -> User:
    return make_user()


@pytest.fixture
def reviewer(make_user: UserFactory) -> User:
    return make_user()


@pytest.fixture
def project(make_project: ProjectFactory, owner: User, reviewer: User) -> Project:
    return make_project(owner, reviewers=(reviewer,))


@pytest.fixture
def owner_client(as_user: ClientFactory, owner: User) -> TestClient:
    return as_user(owner)


def stored_keys(db: Session, project: Project) -> list[str]:
    return list(
        db.execute(
            select(Criterion.key)
            .where(Criterion.project_id == project.id)
            .order_by(Criterion.position)
        ).scalars()
    )


class TestAccessControl:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        responses = [
            api.get(criteria_url(project)),
            api.put(criteria_url(project), json={"criteria": []}),
            api.patch(f"{criteria_url(project)}/1", json={"title": "X"}),
        ]

        assert [response.status_code for response in responses] == [401] * 3

    def test_reviewer_reads_but_cannot_change_the_rubric(
        self, as_user: ClientFactory, project: Project, reviewer: User, db: Session
    ) -> None:
        criterion = add_criterion(db, project, key="accuracy")
        client = as_user(reviewer)

        assert client.get(criteria_url(project)).status_code == 200
        put = client.put(criteria_url(project), json={"criteria": [ordinal("hijacked")]})
        patch = client.patch(criteria_url(project, criterion), json={"title": "Hijacked"})
        assert (put.status_code, patch.status_code) == (403, 403)
        assert error_code(put) == "forbidden"
        assert stored_keys(db, project) == ["accuracy"]

    def test_non_member_gets_404(
        self, as_user: ClientFactory, project: Project, make_user: UserFactory, db: Session
    ) -> None:
        criterion = add_criterion(db, project, key="accuracy")
        client = as_user(make_user())

        responses = [
            client.get(criteria_url(project)),
            client.put(criteria_url(project), json={"criteria": []}),
            client.patch(criteria_url(project, criterion), json={"title": "X"}),
        ]

        assert [response.status_code for response in responses] == [404] * 3
        assert stored_keys(db, project) == ["accuracy"]


class TestReplace:
    def test_stores_the_list_in_order_with_defaults(
        self, owner_client: TestClient, project: Project
    ) -> None:
        body = {
            "criteria": [
                ordinal(
                    "accuracy", weight=2.5, rationale_required=True, description="Is it right?"
                ),
                nominal("verdict"),
            ]
        }

        response = owner_client.put(criteria_url(project), json=body)

        assert response.status_code == 200
        first, second = response.json()["items"]
        assert first == {
            "id": first["id"],
            "position": 1,
            "key": "accuracy",
            "title": "Accuracy",
            "description": "Is it right?",
            "kind": "ordinal",
            "scale_min": 1,
            "scale_max": 5,
            "labels": [],
            "weight": 2.5,
            "rationale_required": True,
        }
        assert (second["position"], second["key"], second["weight"]) == (2, "verdict", 1.0)
        assert second["rationale_required"] is False
        assert [label["label"] for label in second["labels"]] == [
            "Faithful",
            "Minor issue",
            "Hallucination",
        ]
        assert owner_client.get(criteria_url(project)).json() == response.json()

    def test_replaces_the_previous_rubric_completely(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        owner_client.put(
            criteria_url(project),
            json={"criteria": [ordinal("one"), ordinal("two"), ordinal("three")]},
        )

        response = owner_client.put(
            criteria_url(project), json={"criteria": [ordinal("three"), ordinal("one")]}
        )

        assert response.status_code == 200
        assert [(c["position"], c["key"]) for c in response.json()["items"]] == [
            (1, "three"),
            (2, "one"),
        ]
        assert stored_keys(db, project) == ["three", "one"]

    def test_an_empty_list_clears_the_rubric(
        self, owner_client: TestClient, project: Project, db: Session
    ) -> None:
        add_criterion(db, project)

        response = owner_client.put(criteria_url(project), json={"criteria": []})

        assert response.status_code == 200
        assert response.json() == {"items": []}

    def test_ordinal_labels_are_optional_and_returned_sorted(
        self, owner_client: TestClient, project: Project
    ) -> None:
        labels = [{"value": 5, "label": "Excellent"}, {"value": 1, "label": "Poor"}]

        response = owner_client.put(
            criteria_url(project), json={"criteria": [ordinal(labels=labels)]}
        )

        assert response.json()["items"][0]["labels"] == [
            {"value": 1, "label": "Poor"},
            {"value": 5, "label": "Excellent"},
        ]

    @pytest.mark.parametrize("status", ["active", "archived"])
    def test_published_project_is_409_rubric_frozen(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        db: Session,
        status: str,
    ) -> None:
        frozen = make_project(owner, status=status)
        add_criterion(db, frozen, key="accuracy")

        response = as_user(owner).put(criteria_url(frozen), json={"criteria": [ordinal("other")]})

        assert response.status_code == 409
        assert error_code(response) == "rubric_frozen"
        assert stored_keys(db, frozen) == ["accuracy"]

    def test_admin_may_replace_because_owners_may(
        self, as_user: ClientFactory, project: Project, make_user: UserFactory
    ) -> None:
        admin = as_user(make_user(is_admin=True))

        response = admin.put(criteria_url(project), json={"criteria": [ordinal()]})

        assert response.status_code == 200


class TestReplaceValidation:
    @pytest.mark.parametrize(
        ("criterion", "field"),
        [
            (ordinal(key="Accuracy"), "key"),
            (ordinal(key="a"), "key"),
            (ordinal(key="1st"), "key"),
            (ordinal(key="has-dash"), "key"),
            (ordinal(key="x" * 32), "key"),
            (ordinal(title="  "), "title"),
            (ordinal(title="x" * 201), "title"),
            (ordinal(description="x" * 2001), "description"),
            (ordinal(kind="interval"), "kind"),
            (ordinal(scale_min=3, scale_max=3), "scale_max"),
            (ordinal(scale_min=5, scale_max=1), "scale_max"),
            (ordinal(scale_min=0, scale_max=10), "scale_max"),
            (ordinal(scale_max=1.5), "scale_max"),
            (ordinal(labels=[{"value": 6, "label": "Too high"}]), "labels"),
            (
                ordinal(labels=[{"value": 1, "label": "A"}, {"value": 1, "label": "B"}]),
                "labels",
            ),
            (ordinal(labels=[{"value": 1, "label": " "}]), "labels.0.label"),
            (nominal(scale_min=1, scale_max=3), "scale_min"),
            (nominal(labels=[]), "labels"),
            (nominal(labels=[{"value": 0, "label": "Only one"}]), "labels"),
            (ordinal(weight=0), "weight"),
            (ordinal(weight=-1), "weight"),
            (ordinal(weight=1.234), "weight"),
            (ordinal(weight=1000), "weight"),
            (ordinal(rationale_required="yes please"), "rationale_required"),
            (ordinal(position=7), "position"),
        ],
    )
    def test_invalid_criterion_is_422_naming_the_field(
        self,
        owner_client: TestClient,
        project: Project,
        db: Session,
        criterion: dict[str, Any],
        field: str,
    ) -> None:
        add_criterion(db, project, key="existing")

        response = owner_client.put(
            criteria_url(project), json={"criteria": [ordinal("fine"), criterion]}
        )

        assert response.status_code == 422
        assert error_code(response) == "validation_failed"
        fields = [detail["field"] for detail in response.json()["error"]["details"]]
        assert fields == [f"criteria.1.{field}"]
        assert stored_keys(db, project) == ["existing"]

    def test_duplicate_keys_are_reported_on_every_duplicate(
        self, owner_client: TestClient, project: Project
    ) -> None:
        body = {"criteria": [ordinal("accuracy"), ordinal("tone"), ordinal("accuracy")]}

        response = owner_client.put(criteria_url(project), json=body)

        assert response.status_code == 422
        assert response.json()["error"]["details"] == [
            {"field": "criteria.0.key", "issue": "duplicate key"},
            {"field": "criteria.2.key", "issue": "duplicate key"},
        ]

    def test_cross_field_messages_are_readable(
        self, owner_client: TestClient, project: Project
    ) -> None:
        response = owner_client.put(
            criteria_url(project), json={"criteria": [ordinal(scale_min=4, scale_max=2)]}
        )

        assert response.json()["error"]["details"] == [
            {"field": "criteria.0.scale_max", "issue": "must be greater than scale_min"}
        ]

    @pytest.mark.parametrize(
        "body",
        [
            {},
            {"criteria": "all of them"},
            [ordinal()],
            {"criteria": [ordinal(f"key_{n}") for n in range(51)]},
            {"criteria": [], "publish": True},
        ],
    )
    def test_malformed_envelope_is_422(
        self, owner_client: TestClient, project: Project, body: Any
    ) -> None:
        assert owner_client.put(criteria_url(project), json=body).status_code == 422


class TestLabelLength:
    """A scale label is at most 80 characters, the limit the rubric editor enforces."""

    def test_80_characters_are_accepted(self, owner_client: TestClient, project: Project) -> None:
        body = {"criteria": [ordinal(labels=[{"value": 1, "label": "x" * 80}])]}

        response = owner_client.put(criteria_url(project), json=body)

        assert response.status_code == 200
        assert response.json()["items"][0]["labels"] == [{"value": 1, "label": "x" * 80}]

    def test_81_characters_are_a_field_error(
        self, owner_client: TestClient, project: Project
    ) -> None:
        body = {"criteria": [ordinal(labels=[{"value": 1, "label": "x" * 81}])]}

        response = owner_client.put(criteria_url(project), json=body)

        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == [
            "criteria.0.labels.0.label"
        ]


class TestUpdate:
    def test_rewords_a_criterion_even_after_publishing(
        self, as_user: ClientFactory, make_project: ProjectFactory, owner: User, db: Session
    ) -> None:
        active = make_project(owner, status="active")
        criterion = add_criterion(db, active, key="accuracy", title="Accuracy")

        response = as_user(owner).patch(
            criteria_url(active, criterion),
            json={"title": "Factual accuracy", "description": "Check against the source."},
        )

        assert response.status_code == 200
        body = response.json()
        assert (body["id"], body["key"], body["title"], body["description"]) == (
            criterion.id,
            "accuracy",
            "Factual accuracy",
            "Check against the source.",
        )

    @pytest.mark.parametrize(
        "body",
        [{}, {"key": "renamed"}, {"scale_max": 7}, {"weight": 2}, {"title": ""}],
    )
    def test_anything_but_wording_is_422(
        self, owner_client: TestClient, project: Project, db: Session, body: dict[str, Any]
    ) -> None:
        criterion = add_criterion(db, project)

        response = owner_client.patch(criteria_url(project, criterion), json=body)

        assert response.status_code == 422

    def test_criterion_of_another_project_is_404(
        self,
        owner_client: TestClient,
        make_project: ProjectFactory,
        project: Project,
        owner: User,
        db: Session,
    ) -> None:
        other = make_project(owner)
        foreign = add_criterion(db, other, title="Untouched")

        response = owner_client.patch(
            f"{criteria_url(project)}/{foreign.id}", json={"title": "Changed"}
        )

        assert response.status_code == 404
        db.refresh(foreign)
        assert foreign.title == "Untouched"

    def test_unknown_criterion_is_404(self, owner_client: TestClient, project: Project) -> None:
        response = owner_client.patch(f"{criteria_url(project)}/999999", json={"title": "X"})

        assert response.status_code == 404
        assert error_code(response) == "not_found"
