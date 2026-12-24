"""A draft the API confirmed is never lost when the lease runs out (QA defect M2-D1).

The reviewer who claims the same item again gets what they had saved, on the new assignment,
and is told so. What they gave up themselves (a release) stays discarded.
"""

from typing import Any

import pytest
from sqlalchemy.orm import Session

from app.models import Criterion, Project, User
from tests.api.reviewing import add_rubric, assignment_row, assignment_url, claimed, scores_for
from tests.conftest import ClientFactory, FakeClock, ProjectFactory, UserFactory, add_items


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


@pytest.fixture
def items(db: Session, project: Project, owner: User, rubric: list[Criterion]) -> None:
    add_items(db, project, owner, 2)


def partial_draft(assignment: dict[str, Any]) -> dict[str, Any]:
    first, second, *_ = assignment["criteria"]
    return {
        "scores": {
            str(first["id"]): {"value": 4, "rationale": "Names the wrong minister."},
            str(second["id"]): {"value": None, "rationale": "  not sure yet "},
        },
        "comment": "Check the date.",
    }


def lapse(clock: FakeClock, project: Project) -> None:
    clock.advance(minutes=project.lease_minutes, seconds=1)


@pytest.mark.usefixtures("items")
class TestDraftRecovery:
    def test_the_saved_draft_is_on_the_new_assignment_and_marked_as_recovered(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock, db: Session
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        assert held["draft_recovered"] is False
        draft = partial_draft(held)
        assert client.put(assignment_url(held["id"], "draft"), json=draft).status_code == 200
        lapse(clock, project)

        again = claimed(client, project)

        assert again["item"]["id"] == held["item"]["id"]
        assert again["id"] != held["id"]
        assert again["draft"] == draft
        assert again["draft_recovered"] is True
        # The fact is stored: a reload of the page still says where the draft came from.
        assert client.get(assignment_url(again["id"])).json()["draft_recovered"] is True
        # The old assignment keeps its copy; nothing is moved or deleted.
        assert assignment_row(db, held["id"]).status == "expired"
        assert client.get(assignment_url(held["id"])).json()["draft"] == draft

    def test_the_recovered_draft_can_be_completed_and_submitted(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        client.put(assignment_url(held["id"], "draft"), json=partial_draft(held))
        lapse(clock, project)
        again = claimed(client, project)

        submitted = client.post(
            assignment_url(again["id"], "submit"), json={"scores": scores_for(again)}
        )

        assert submitted.status_code == 200
        assert submitted.json()["status"] == "submitted"

    def test_it_survives_several_lapses_in_a_row(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        draft = partial_draft(held)
        client.put(assignment_url(held["id"], "draft"), json=draft)

        for _ in range(3):
            lapse(clock, project)
            held = claimed(client, project)

        assert held["draft"] == draft
        assert held["draft_recovered"] is True

    def test_a_comment_alone_is_carried_over_too(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        client.put(assignment_url(held["id"], "draft"), json={"comment": "Only a note."})
        lapse(clock, project)

        again = claimed(client, project)

        assert again["draft"] == {"scores": {}, "comment": "Only a note."}
        assert again["draft_recovered"] is True

    @pytest.mark.parametrize("saved_blank_form", [False, True])
    def test_nothing_entered_means_nothing_recovered(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        clock: FakeClock,
        saved_blank_form: bool,
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        if saved_blank_form:
            # What the workspace sends after an entry was typed and deleted again.
            blank = {str(c["id"]): {"value": None, "rationale": ""} for c in held["criteria"]}
            client.put(assignment_url(held["id"], "draft"), json={"scores": blank, "comment": ""})
        lapse(clock, project)

        again = claimed(client, project)

        assert again["draft"] == {"scores": {}, "comment": ""}
        assert again["draft_recovered"] is False

    def test_a_draft_given_up_with_a_release_stays_discarded(
        self, db: Session, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        first = claimed(client, project)
        client.put(assignment_url(first["id"], "draft"), json=partial_draft(first))
        client.post(assignment_url(first["id"], "release"))
        other = claimed(client, project)
        client.post(assignment_url(other["id"], "submit"), json={"scores": scores_for(other)})

        back = claimed(client, project)

        assert back["item"]["id"] == first["item"]["id"]
        assert back["skipped_before"] is True
        assert back["draft"] == {"scores": {}, "comment": ""}
        assert back["draft_recovered"] is False

    def test_only_the_reviewers_own_draft_is_carried_over(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        clock: FakeClock,
    ) -> None:
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        held = claimed(rita_client, project)
        rita_client.put(assignment_url(held["id"], "draft"), json=partial_draft(held))
        lapse(clock, project)

        theirs = claimed(ravi_client, project)

        assert theirs["item"]["id"] == held["item"]["id"]
        assert theirs["draft"] == {"scores": {}, "comment": ""}
        assert theirs["draft_recovered"] is False
