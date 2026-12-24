"""Skip means "someone else, or later" (docs/SPEC.md section 3.5.1; QA defect M2-D2).

An item a reviewer released is handed to them again only when nothing else is left for them,
and then says so. Other reviewers are not affected by somebody else's skip.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Criterion, Project, User
from tests.api.reviewing import API, add_rubric, assignment_url, claim, claimed, scores_for
from tests.conftest import ClientFactory, ProjectFactory, UserFactory, add_items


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
def project(make_project: ProjectFactory, owner: User, rita: User, ravi: User) -> Project:
    return make_project(owner, status="active", reviewers=(rita, ravi), reviews_per_item=2)


@pytest.fixture
def rubric(db: Session, project: Project) -> list[Criterion]:
    return add_rubric(db, project)


def skip(client: TestClient, assignment: dict[str, object]) -> None:
    assert client.post(assignment_url(int(str(assignment["id"])), "release")).status_code == 204


def submit(client: TestClient, assignment: dict[str, object]) -> None:
    response = client.post(
        assignment_url(int(str(assignment["id"])), "submit"),
        json={"scores": scores_for(assignment)},
    )
    assert response.status_code == 200, response.text


def summary(client: TestClient, project: Project) -> dict[str, object]:
    body: dict[str, object] = client.get(f"{API}/projects/{project.id}/queue/summary").json()
    return body


@pytest.mark.usefixtures("rubric")
class TestSkip:
    def test_the_next_claim_hands_out_another_item(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project, owner: User
    ) -> None:
        add_items(db, project, owner, 3)
        client = as_user(rita)
        first = claimed(client, project)
        skip(client, first)

        second = claimed(client, project)

        assert second["item"]["id"] != first["item"]["id"]
        assert second["skipped_before"] is False

    def test_a_skipped_item_stays_behind_every_other_item_however_often_it_is_skipped(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project, owner: User
    ) -> None:
        add_items(db, project, owner, 3)
        client = as_user(rita)
        skipped = claimed(client, project)
        skip(client, skipped)

        handed = []
        for _ in range(2):
            held = claimed(client, project)
            handed.append(held["item"]["id"])
            submit(client, held)

        assert skipped["item"]["id"] not in handed
        assert len(set(handed)) == 2

    def test_the_skipped_item_comes_back_when_nothing_else_is_left_and_says_so(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project, owner: User
    ) -> None:
        add_items(db, project, owner, 2)
        client = as_user(rita)
        skipped = claimed(client, project)
        skip(client, skipped)
        submit(client, claimed(client, project))

        back = claimed(client, project)

        assert back["item"]["id"] == skipped["item"]["id"]
        assert back["id"] != skipped["id"]
        assert back["skipped_before"] is True
        # Reading it again says the same: the fact is stored with the assignment.
        assert client.get(assignment_url(back["id"])).json()["skipped_before"] is True
        # It can be reviewed like any other item, so the queue never dead-ends on it.
        submit(client, back)
        assert claim(client, project).status_code == 204

    def test_a_single_reviewer_with_one_item_gets_it_back_instead_of_an_empty_queue(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project, owner: User
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        for _ in range(3):
            held = claimed(client, project)
            skip(client, held)

        assert claimed(client, project)["skipped_before"] is True

    def test_another_reviewer_is_handed_the_skipped_item_first_as_before(
        self,
        db: Session,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        owner: User,
    ) -> None:
        add_items(db, project, owner, 3)
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        skipped = claimed(rita_client, project)
        skip(rita_client, skipped)

        theirs = claimed(ravi_client, project)

        assert theirs["item"]["id"] == skipped["item"]["id"]
        assert theirs["skipped_before"] is False

    def test_the_summary_counts_skipped_items_as_available_and_says_how_many(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project, owner: User
    ) -> None:
        add_items(db, project, owner, 3)
        client = as_user(rita)
        assert summary(client, project) == {
            "available_to_me": 3,
            "skipped_by_me": 0,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }

        skip(client, claimed(client, project))
        skip(client, claimed(client, project))
        # Skipping the same item twice still counts it once.
        assert summary(client, project)["skipped_by_me"] == 2
        submit(client, claimed(client, project))

        assert summary(client, project) == {
            "available_to_me": 2,
            "skipped_by_me": 2,
            "submitted_by_me": 1,
            "active_assignment_id": None,
        }

    def test_an_item_whose_lease_ran_out_is_not_a_skipped_item(
        self,
        db: Session,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        owner: User,
        clock: object,
    ) -> None:
        add_items(db, project, owner, 2)
        client = as_user(rita)
        first = claimed(client, project)
        clock.advance(minutes=project.lease_minutes, seconds=1)  # type: ignore[attr-defined]

        again = claimed(client, project)

        # Running out of time is not a decision against the item: it is first in line again.
        assert again["item"]["id"] == first["item"]["id"]
        assert again["skipped_before"] is False
        assert summary(client, project)["skipped_by_me"] == 0
