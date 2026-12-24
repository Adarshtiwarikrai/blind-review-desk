"""The reviewer's queue summary (docs/SPEC.md section 3.4)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Assignment, Criterion, Project, User
from tests.api.reviewing import (
    API,
    add_rubric,
    assignment_url,
    claim,
    claimed,
    scores_for,
)
from tests.conftest import (
    ClientFactory,
    FakeClock,
    ProjectFactory,
    QueryCounter,
    UserFactory,
    add_criterion,
    add_items,
    error_code,
)


@pytest.fixture
def owner(make_user: UserFactory) -> User:
    return make_user(display_name="Olivia Owner")


@pytest.fixture
def rita(make_user: UserFactory) -> User:
    return make_user(display_name="Rita Reviewer")


@pytest.fixture
def ravi(make_user: UserFactory) -> User:
    return make_user(display_name="Ravi Reviewer")


@pytest.fixture
def adjudicator(make_user: UserFactory) -> User:
    return make_user(display_name="Adele Adjudicator")


@pytest.fixture
def project(
    make_project: ProjectFactory, owner: User, rita: User, ravi: User, adjudicator: User
) -> Project:
    return make_project(owner, status="active", reviewers=(rita, ravi), adjudicators=(adjudicator,))


@pytest.fixture
def rubric(db: Session, project: Project) -> list[Criterion]:
    return add_rubric(db, project)


def summary_url(project: Project) -> str:
    return f"{API}/projects/{project.id}/queue/summary"


def summary(client: TestClient, project: Project) -> dict[str, Any]:
    response = client.get(summary_url(project))
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def review_next(client: TestClient, project: Project) -> dict[str, Any]:
    assignment = claimed(client, project)
    response = client.post(
        assignment_url(assignment["id"], "submit"), json={"scores": scores_for(assignment)}
    )
    assert response.status_code == 200, response.text
    return assignment


def drain(client: TestClient, project: Project) -> int:
    """Review until nothing is left for this reviewer; how many reviews that took."""
    done = 0
    while claim(client, project).status_code == 200:
        review_next(client, project)
        done += 1
    return done


class TestAccess:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        response = api.get(summary_url(project))

        assert (response.status_code, error_code(response)) == (401, "unauthenticated")

    @pytest.mark.parametrize("role", ["owner", "adjudicator"])
    def test_members_who_are_not_reviewers_get_403(
        self, as_user: ClientFactory, project: Project, role: str, request: pytest.FixtureRequest
    ) -> None:
        response = as_user(request.getfixturevalue(role)).get(summary_url(project))

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_non_member_gets_404(
        self, as_user: ClientFactory, make_user: UserFactory, project: Project
    ) -> None:
        response = as_user(make_user()).get(summary_url(project))

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_a_project_that_does_not_exist_is_404(self, as_user: ClientFactory, rita: User) -> None:
        response = as_user(rita).get(f"{API}/projects/{2**40}/queue/summary")

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_a_project_id_that_is_not_a_positive_integer_is_422(
        self, as_user: ClientFactory, rita: User
    ) -> None:
        response = as_user(rita).get(f"{API}/projects/zero/queue/summary")

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_an_admin_may_read_it_like_every_project_resource(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        add_items(db, project, owner, 2)

        body = summary(as_user(make_user(is_admin=True)), project)

        assert body == {
            "available_to_me": 2,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }


@pytest.mark.usefixtures("rubric")
class TestSummary:
    def test_an_empty_queue(self, as_user: ClientFactory, rita: User, project: Project) -> None:
        assert summary(as_user(rita), project) == {
            "available_to_me": 0,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }

    def test_it_follows_the_reviewer_through_claim_submit_and_release(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        add_items(db, project, owner, 3)
        client = as_user(rita)
        assert summary(client, project)["available_to_me"] == 3

        first = claimed(client, project)
        assert summary(client, project) == {
            "available_to_me": 2,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": first["id"],
        }

        client.post(assignment_url(first["id"], "submit"), json={"scores": scores_for(first)})
        assert summary(client, project) == {
            "available_to_me": 2,
            "skipped_by_me": 0,
            "submitted_by_me": 1,
            "active_assignment_id": None,
        }

        second = claimed(client, project)
        client.post(assignment_url(second["id"], "release"))
        assert summary(client, project) == {
            "available_to_me": 2,
            "skipped_by_me": 1,
            "submitted_by_me": 1,
            "active_assignment_id": None,
        }

    def test_only_items_a_claim_could_hand_out_are_available(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        add_items(db, project, owner, 4)
        add_items(db, project, owner, 1, status="needs_adjudication", slots_taken=2)
        add_items(db, project, owner, 1, status="resolved", slots_taken=2, submitted_count=2)
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 5)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        review_next(rita_client, project)  # first item: reviewed by Rita, one slot left
        review_next(ravi_client, project)  # first item: now full and routed
        claimed(ravi_client, project)  # second item: one slot held by Ravi, one free

        # Rita: the three untouched or half-claimed items. Ravi: the two he does not hold.
        assert summary(rita_client, project)["available_to_me"] == 3
        assert summary(ravi_client, project)["available_to_me"] == 2
        assert summary(rita_client, other)["available_to_me"] == 5

    def test_an_item_whose_only_free_slot_is_taken_by_someone_else_is_not_available(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        db: Session,
    ) -> None:
        project = make_project(owner, status="active", reviewers=(rita, ravi), reviews_per_item=1)
        add_criterion(db, project)
        add_items(db, project, owner, 1)
        claimed(as_user(ravi), project)

        assert summary(as_user(rita), project)["available_to_me"] == 0

    def test_a_lapsed_lease_neither_blocks_its_item_nor_counts_as_active(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        db: Session,
        clock: FakeClock,
    ) -> None:
        project = make_project(owner, status="active", reviewers=(rita, ravi), reviews_per_item=1)
        add_criterion(db, project)
        add_items(db, project, owner, 1)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        abandoned = claimed(rita_client, project)

        clock.advance(minutes=31)

        # The item is full on paper; the next claim will free it, for either reviewer.
        expected = {
            "available_to_me": 1,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }
        assert summary(ravi_client, project) == expected
        assert summary(rita_client, project) == expected
        # Reading the summary changed nothing.
        status = db.execute(
            select(Assignment.status)
            .where(Assignment.id == abandoned["id"])
            .execution_options(populate_existing=True)
        ).scalar_one()
        assert status == "claimed"

    def test_a_lapsed_lease_on_an_item_with_a_free_slot_counts_the_item_once(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 1)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        claimed(rita_client, project)

        clock.advance(hours=1)

        assert summary(ravi_client, project)["available_to_me"] == 1
        assert summary(rita_client, project)["available_to_me"] == 1

    def test_a_lapsed_lease_does_not_reopen_an_item_the_caller_already_reviewed(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 1)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        review_next(rita_client, project)
        claimed(ravi_client, project)

        clock.advance(hours=1)

        assert summary(rita_client, project) == {
            "available_to_me": 0,
            "skipped_by_me": 0,
            "submitted_by_me": 1,
            "active_assignment_id": None,
        }
        assert summary(ravi_client, project)["available_to_me"] == 1

    def test_available_is_exactly_what_the_reviewer_can_then_review(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 6)
        add_items(db, project, owner, 2, priority=5)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        review_next(rita_client, project)
        review_next(ravi_client, project)
        review_next(ravi_client, project)
        claimed(rita_client, project)
        clock.advance(hours=2)  # Rita's claim lapses
        claimed(ravi_client, project)

        promised = summary(rita_client, project)

        assert promised["active_assignment_id"] is None
        assert drain(rita_client, project) == promised["available_to_me"]
        assert summary(rita_client, project)["available_to_me"] == 0

    @pytest.mark.parametrize("status", ["draft", "archived"])
    def test_nothing_is_available_outside_an_active_project(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        status: str,
    ) -> None:
        add_items(db, project, owner, 3)
        client = as_user(rita)
        review_next(client, project)
        project.status = status
        db.commit()

        assert summary(client, project) == {
            "available_to_me": 0,
            "skipped_by_me": 0,
            "submitted_by_me": 1,
            "active_assignment_id": None,
        }

    def test_reviews_in_other_projects_and_by_other_reviewers_are_not_mine(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 2)
        add_items(db, project, owner, 2)
        rita_client = as_user(rita)
        review_next(rita_client, other)
        elsewhere = claimed(rita_client, other)
        review_next(as_user(ravi), project)

        assert summary(rita_client, project) == {
            "available_to_me": 2,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }
        assert summary(rita_client, other)["active_assignment_id"] == elsewhere["id"]

    def test_the_number_of_queries_does_not_depend_on_the_size_of_the_queue(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        add_items(db, project, owner, 2)
        large = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, large)
        add_items(db, large, owner, 80)
        client = as_user(rita)
        for _ in range(5):
            review_next(client, large)

        queries.reset()
        summary(client, project)
        small = queries.count
        queries.reset()
        body = summary(client, large)

        assert queries.count == small
        assert body == {
            "available_to_me": 75,
            "skipped_by_me": 0,
            "submitted_by_me": 5,
            "active_assignment_id": None,
        }
