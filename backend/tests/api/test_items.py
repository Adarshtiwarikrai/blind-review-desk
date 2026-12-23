"""Items: the filterable, keyset-paginated list and the detail with reviews and final scores."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Assignment, FinalScore, Item, Project, Score, User
from tests.conftest import (
    ClientFactory,
    ProjectFactory,
    QueryCounter,
    UserFactory,
    add_criterion,
    add_items,
    error_code,
)


def items_url(project: Project, item: Item | None = None) -> str:
    base = f"/api/v1/projects/{project.id}/items"
    return base if item is None else f"{base}/{item.id}"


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
def project(
    make_project: ProjectFactory, owner: User, reviewer: User, adjudicator: User
) -> Project:
    return make_project(owner, status="active", reviewers=(reviewer,), adjudicators=(adjudicator,))


@pytest.fixture
def owner_client(as_user: ClientFactory, owner: User) -> TestClient:
    return as_user(owner)


def walk(client: TestClient, url: str, **params: str | int) -> list[int]:
    """Follow next_cursor to the end and return every id seen, in order."""
    seen: list[int] = []
    cursor: str | None = None
    while True:
        page = client.get(url, params=params | ({"cursor": cursor} if cursor else {})).json()
        seen += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            return seen


class TestAccessControl:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        assert api.get(items_url(project)).status_code == 401
        assert api.get(f"{items_url(project)}/1").status_code == 401

    @pytest.mark.parametrize("role", ["owner", "adjudicator"])
    def test_owner_and_adjudicator_may_read(
        self,
        as_user: ClientFactory,
        project: Project,
        owner: User,
        db: Session,
        role: str,
        request: pytest.FixtureRequest,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(request.getfixturevalue(role))

        assert client.get(items_url(project)).status_code == 200
        assert client.get(items_url(project, item)).status_code == 200

    def test_reviewer_gets_403_so_blind_review_cannot_be_bypassed(
        self, as_user: ClientFactory, project: Project, owner: User, reviewer: User, db: Session
    ) -> None:
        (item,) = add_items(db, project, owner, 1, model_label="secret-model")
        client = as_user(reviewer)

        listing = client.get(items_url(project))
        detail = client.get(items_url(project, item))

        assert (listing.status_code, detail.status_code) == (403, 403)
        assert error_code(listing) == "forbidden"
        assert "secret-model" not in listing.text + detail.text

    def test_non_member_gets_404(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        project: Project,
        owner: User,
        db: Session,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(make_user())

        assert client.get(items_url(project)).status_code == 404
        assert client.get(items_url(project, item)).status_code == 404

    def test_admin_may_read_any_project(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        project: Project,
        owner: User,
        db: Session,
    ) -> None:
        add_items(db, project, owner, 2)

        response = as_user(make_user(is_admin=True)).get(items_url(project))

        assert len(response.json()["items"]) == 2

    def test_item_of_another_project_is_404_even_for_an_owner_of_both(
        self,
        owner_client: TestClient,
        make_project: ProjectFactory,
        project: Project,
        owner: User,
        db: Session,
    ) -> None:
        other = make_project(owner)
        (foreign,) = add_items(db, other, owner, 1)

        response = owner_client.get(f"{items_url(project)}/{foreign.id}")

        assert response.status_code == 404
        assert error_code(response) == "not_found"


class TestList:
    def test_row_shape(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        (item,) = add_items(
            db,
            project,
            owner,
            1,
            prompt="p" * 500,
            priority=7,
            status="needs_adjudication",
            disagreement=Decimal("0.4375"),
        )

        body = owner_client.get(items_url(project)).json()

        assert body["next_cursor"] is None
        (row,) = body["items"]
        assert row == {
            "id": item.id,
            "external_id": "item-00000",
            "model_label": "model-a",
            "status": "needs_adjudication",
            "priority": 7,
            "reviews_needed": 2,
            "submitted_count": 0,
            "disagreement": 0.4375,
            "prompt_preview": "p" * 200,
            "created_at": row["created_at"],
        }

    def test_filters_by_status_model_label_and_external_id_prefix(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        open_a = add_items(db, project, owner, 2, model_label="model-a")
        resolved_b = add_items(db, project, owner, 2, model_label="model-b", status="resolved")
        open_b = add_items(db, project, owner, 1, model_label="model-b")
        url = items_url(project)

        def ids(**params: str) -> list[int]:
            return [item["id"] for item in owner_client.get(url, params=params).json()["items"]]

        assert ids(status="resolved") == [item.id for item in resolved_b]
        assert ids(model_label="model-a") == [item.id for item in open_a]
        assert ids(status="open", model_label="model-b") == [item.id for item in open_b]
        assert ids(q="item-0000") == [item.id for item in open_a + resolved_b + open_b]
        assert ids(q="item-00003") == [resolved_b[1].id]
        assert ids(q="ITEM") == []
        assert ids(status="needs_adjudication") == []

    def test_q_is_a_literal_prefix_not_a_like_pattern(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        add_items(db, project, owner, 3)
        url = items_url(project)

        assert owner_client.get(url, params={"q": "%"}).json()["items"] == []
        assert owner_client.get(url, params={"q": "item_0000"}).json()["items"] == []

    def test_lists_only_the_projects_own_items(
        self,
        owner_client: TestClient,
        make_project: ProjectFactory,
        project: Project,
        owner: User,
        db: Session,
    ) -> None:
        mine = add_items(db, project, owner, 2)
        add_items(db, make_project(owner), owner, 3)

        assert walk(owner_client, items_url(project)) == [item.id for item in mine]

    @pytest.mark.parametrize(
        ("params", "field"),
        [
            ({"status": "closed"}, "status"),
            ({"limit": "0"}, "limit"),
            ({"limit": "101"}, "limit"),
            ({"model_label": "x" * 61}, "model_label"),
        ],
    )
    def test_invalid_query_is_422(
        self, owner_client: TestClient, project: Project, params: dict[str, str], field: str
    ) -> None:
        response = owner_client.get(items_url(project), params=params)

        assert response.status_code == 422
        assert response.json()["error"]["details"][0]["field"] == field

    @pytest.mark.parametrize("cursor", ["garbage!", "WyJ4Il0", "WzEsMl0"])
    def test_bad_cursor_is_400(
        self, owner_client: TestClient, project: Project, cursor: str
    ) -> None:
        response = owner_client.get(items_url(project), params={"cursor": cursor})

        assert response.status_code == 400
        assert error_code(response) == "invalid_cursor"


class TestKeysetWalk:
    """Acceptance: 600 items, pages of 50, each id exactly once, also with inserts mid-walk."""

    def test_each_item_appears_exactly_once(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        expected = [item.id for item in add_items(db, project, owner, 600)]

        assert walk(owner_client, items_url(project), limit=50) == expected

    def test_rows_inserted_mid_walk_cause_no_duplicates_or_gaps(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        existing = [item.id for item in add_items(db, project, owner, 600)]
        url = items_url(project)

        seen: list[int] = []
        cursor: str | None = None
        for page_number in range(1, 100):
            params: dict[str, str | int] = {"limit": 50}
            if cursor:
                params["cursor"] = cursor
            page = owner_client.get(url, params=params).json()
            seen += [item["id"] for item in page["items"]]
            cursor = page["next_cursor"]
            if page_number == 4:
                add_items(db, project, owner, 10)
            if cursor is None:
                break

        assert len(seen) == len(set(seen))
        assert [item_id for item_id in seen if item_id in set(existing)] == existing
        assert len(seen) == 610  # the new rows sort after every existing one and are reached too

    def test_a_filtered_walk_is_also_exact(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        add_items(db, project, owner, 30, model_label="model-a")
        wanted = [item.id for item in add_items(db, project, owner, 45, model_label="model-b")]
        add_items(db, project, owner, 30, model_label="model-c")

        assert walk(owner_client, items_url(project), limit=20, model_label="model-b") == wanted

    def test_a_page_costs_the_same_number_of_queries_whatever_its_size(
        self,
        owner_client: TestClient,
        project: Project,
        owner: User,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        add_items(db, project, owner, 60)
        url = items_url(project)

        queries.reset()
        owner_client.get(url, params={"limit": 2})
        small = queries.count
        queries.reset()
        owner_client.get(url, params={"limit": 50})

        assert queries.count == small


class TestDetail:
    def test_item_without_reviews(
        self, owner_client: TestClient, project: Project, owner: User, db: Session
    ) -> None:
        (item,) = add_items(
            db, project, owner, 1, metadata_={"topic": "sport"}, prompt="Full prompt text"
        )

        response = owner_client.get(items_url(project, item))

        assert response.status_code == 200
        body = response.json()
        assert body == {
            "id": item.id,
            "external_id": "item-00000",
            "prompt": "Full prompt text",
            "response": "A summary.",
            "model_label": "model-a",
            "metadata": {"topic": "sport"},
            "status": "open",
            "priority": 0,
            "reviews_needed": 2,
            "submitted_count": 0,
            "disagreement": None,
            "created_at": body["created_at"],
            "reviews": [],
            "final_scores": [],
        }

    def test_includes_submitted_reviews_and_final_scores_but_not_open_claims(
        self,
        owner_client: TestClient,
        make_user: UserFactory,
        project: Project,
        owner: User,
        reviewer: User,
        adjudicator: User,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        accuracy = add_criterion(db, project, position=1, key="accuracy")
        tone = add_criterion(db, project, position=2, key="tone")
        (item,) = add_items(db, project, owner, 1, status="resolved", reviews_needed=3)
        second_reviewer = make_user(display_name="Ravi Reviewer")
        still_working = make_user(display_name="Ren Reviewer")
        start = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)

        def assignment(user: User, status: str, minutes: int) -> Assignment:
            submitted = status == "submitted"
            row = Assignment(
                item_id=item.id,
                project_id=project.id,
                reviewer_id=user.id,
                status=status,
                comment="Looks fine." if submitted else "",
                claimed_at=start,
                lease_expires_at=start + timedelta(minutes=30),
                submitted_at=start + timedelta(minutes=minutes) if submitted else None,
                duration_seconds=minutes * 60 if submitted else None,
            )
            db.add(row)
            db.flush()
            return row

        first = assignment(reviewer, "submitted", 5)
        second = assignment(second_reviewer, "submitted", 9)
        assignment(still_working, "claimed", 0)
        for row, user, values in ((first, reviewer, (4, 2)), (second, second_reviewer, (5, 2))):
            for criterion, value in zip((accuracy, tone), values, strict=True):
                db.add(
                    Score(
                        assignment_id=row.id,
                        item_id=item.id,
                        criterion_id=criterion.id,
                        reviewer_id=user.id,
                        value=value,
                        rationale=f"Because {value}",
                    )
                )
        db.add_all(
            [
                FinalScore(
                    item_id=item.id,
                    criterion_id=accuracy.id,
                    value=4,
                    source="adjudicated",
                    adjudicator_id=adjudicator.id,
                    note="Second reviewer over-scored.",
                ),
                FinalScore(item_id=item.id, criterion_id=tone.id, value=2, source="consensus"),
            ]
        )
        db.commit()

        queries.reset()
        response = owner_client.get(items_url(project, item))
        # Session lookup, permission check, then item, reviews, scores and final scores.
        assert queries.count == 6

        assert response.status_code == 200
        body = response.json()
        assert [
            (review["assignment_id"], review["reviewer"], review["duration_seconds"])
            for review in body["reviews"]
        ] == [
            (first.id, {"id": reviewer.id, "display_name": "Rita Reviewer"}, 300),
            (second.id, {"id": second_reviewer.id, "display_name": "Ravi Reviewer"}, 540),
        ]
        assert body["reviews"][0]["comment"] == "Looks fine."
        assert body["reviews"][0]["submitted_at"] == "2026-03-01T09:05:00Z"
        assert body["reviews"][0]["scores"] == [
            {"criterion_id": accuracy.id, "value": 4, "rationale": "Because 4"},
            {"criterion_id": tone.id, "value": 2, "rationale": "Because 2"},
        ]
        assert body["reviews"][1]["scores"][0]["value"] == 5
        assert [
            {
                key: final[key]
                for key in ("criterion_id", "value", "source", "adjudicator_id", "note")
            }
            for final in body["final_scores"]
        ] == [
            {
                "criterion_id": accuracy.id,
                "value": 4,
                "source": "adjudicated",
                "adjudicator_id": adjudicator.id,
                "note": "Second reviewer over-scored.",
            },
            {
                "criterion_id": tone.id,
                "value": 2,
                "source": "consensus",
                "adjudicator_id": None,
                "note": "",
            },
        ]

    def test_unknown_item_is_404(self, owner_client: TestClient, project: Project) -> None:
        assert owner_client.get(f"{items_url(project)}/999999").status_code == 404

    def test_impossible_id_is_422(self, owner_client: TestClient, project: Project) -> None:
        assert owner_client.get(f"{items_url(project)}/0").status_code == 422
