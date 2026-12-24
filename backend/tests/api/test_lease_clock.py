"""The time left on a lease is told in seconds by the API's clock (QA defect M2-D3).

A client that compares ``lease_expires_at`` with its own clock is wrong by however much the two
clocks differ; one that counts down from ``lease_seconds_remaining`` is not.
"""

import pytest
from sqlalchemy.orm import Session

from app.models import Project, User
from tests.api.reviewing import add_rubric, assignment_url, claimed, scores_for
from tests.conftest import ClientFactory, FakeClock, ProjectFactory, UserFactory, add_items


@pytest.fixture
def rita(make_user: UserFactory) -> User:
    return make_user(display_name="Rita Reviewer")


@pytest.fixture
def project(
    db: Session, make_user: UserFactory, make_project: ProjectFactory, rita: User
) -> Project:
    owner = make_user(display_name="Olivia Owner")
    project = make_project(owner, status="active", reviewers=(rita,), lease_minutes=30)
    add_rubric(db, project)
    add_items(db, project, owner, 2)
    return project


class TestLeaseSecondsRemaining:
    def test_a_fresh_claim_has_the_whole_lease(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        assert claimed(as_user(rita), project)["lease_seconds_remaining"] == 30 * 60

    def test_it_counts_down_with_the_api_clock_and_rounds_down(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)

        clock.advance(minutes=12, seconds=3.5)

        assert client.get(assignment_url(held["id"])).json()["lease_seconds_remaining"] == 1076
        # Claiming again returns the same assignment, with the time that is left now.
        assert claimed(client, project)["lease_seconds_remaining"] == 1076

    def test_a_heartbeat_and_a_draft_save_both_say_how_long_is_left(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        clock.advance(minutes=10)

        saved = client.put(assignment_url(held["id"], "draft"), json={"comment": "x"}).json()
        beat = client.post(assignment_url(held["id"], "heartbeat")).json()

        # Saving does not extend the lease; the heartbeat does.
        assert saved["lease_seconds_remaining"] == 20 * 60
        assert beat["lease_seconds_remaining"] == 30 * 60

    def test_it_is_zero_once_the_lease_has_passed_never_negative(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)

        clock.advance(minutes=45)

        assert client.get(assignment_url(held["id"])).json()["lease_seconds_remaining"] == 0

    def test_it_is_zero_for_a_submitted_review(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)

        submitted = client.post(
            assignment_url(held["id"], "submit"), json={"scores": scores_for(held)}
        ).json()

        assert submitted["status"] == "submitted"
        assert submitted["lease_seconds_remaining"] == 0
