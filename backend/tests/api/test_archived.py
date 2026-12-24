"""An archived project is read-only (docs/SPEC.md 3.4, "Archived projects").

Settings and rubric wording are final, nothing is claimed, saved or submitted in it, and the
claims that were open when it was archived end at that moment. Reading stays possible, and so
does managing who has access.
"""

from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.models import Assignment, Criterion, Item, Project, User
from tests.api.reviewing import (
    add_rubric,
    assignment_row,
    assignment_url,
    claim,
    claimed,
    item_row,
    scores_for,
)
from tests.conftest import (
    ClientFactory,
    FakeClock,
    ProjectFactory,
    UserFactory,
    add_items,
    error_code,
)

API = "/api/v1"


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
def items(db: Session, project: Project, owner: User, rubric: list[Criterion]) -> list[Item]:
    return add_items(db, project, owner, 2)


def archive(as_user: ClientFactory, owner: User, project: Project) -> None:
    response = as_user(owner).post(f"{API}/projects/{project.id}/archive")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "archived"


def refusal(response: Any) -> tuple[int, str]:
    return response.status_code, error_code(response)


ARCHIVED = (409, "project_archived")


class TestArchivingEndsOpenClaims:
    def test_open_claims_end_and_give_their_slots_back(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        ravi: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        hers, his = claimed(as_user(rita), project), claimed(as_user(ravi), project)
        # Both reviewers hold the same item: two slots of one row are given back together.
        assert hers["item"]["id"] == his["item"]["id"]
        assert item_row(db, hers["item"]["id"]).slots_taken == 2

        archive(as_user, owner, project)

        assert assignment_row(db, hers["id"]).status == "expired"
        assert assignment_row(db, his["id"]).status == "expired"
        assert item_row(db, hers["item"]["id"]).slots_taken == 0

    def test_a_submitted_review_is_untouched(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        client = as_user(rita)
        mine = claimed(client, project)
        client.post(assignment_url(mine["id"], "submit"), json={"scores": scores_for(mine)})

        archive(as_user, owner, project)

        assert assignment_row(db, mine["id"]).status == "submitted"
        item = item_row(db, mine["item"]["id"])
        assert (item.slots_taken, item.submitted_count) == (1, 1)

    def test_the_draft_of_an_ended_claim_stays_readable(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
    ) -> None:
        client = as_user(rita)
        mine = claimed(client, project)
        client.put(assignment_url(mine["id"], "draft"), json={"comment": "Half done."})

        archive(as_user, owner, project)

        read = client.get(assignment_url(mine["id"]))
        assert read.status_code == 200
        assert read.json()["status"] == "expired"
        assert read.json()["draft"]["comment"] == "Half done."
        assert read.json()["lease_seconds_remaining"] == 0


class TestNothingIsWrittenInAnArchivedProject:
    @pytest.mark.parametrize("action", ["draft", "heartbeat", "release", "submit"])
    def test_the_reviewer_is_told_the_project_is_archived_not_that_time_ran_out(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
        action: str,
    ) -> None:
        client = as_user(rita)
        mine = claimed(client, project)
        archive(as_user, owner, project)

        if action == "draft":
            response = client.put(assignment_url(mine["id"], "draft"), json={"comment": "late"})
        elif action == "submit":
            response = client.post(
                assignment_url(mine["id"], "submit"), json={"scores": scores_for(mine)}
            )
        else:
            response = client.post(assignment_url(mine["id"], action))

        assert refusal(response) == ARCHIVED
        row = assignment_row(db, mine["id"])
        assert (row.status, row.comment) == ("expired", "")
        assert item_row(db, mine["item"]["id"]).submitted_count == 0

    def test_a_claim_is_refused_and_leaves_nothing_behind(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        archive(as_user, owner, project)

        assert refusal(claim(as_user(rita), project)) == (409, "project_not_active")
        assert db.execute(select(Assignment.id)).all() == []

    def test_a_claim_that_reaches_the_queue_after_the_archive_is_rolled_back(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The request read the project while it was active; it is archived before the claim
        statement runs. The claim must notice, not hand out an item in an archived project."""
        from app.services import assignments as service

        real = service._claim_once
        client = as_user(rita)

        def archived_meanwhile(session: Session, **kwargs: Any) -> int | None:
            # As another request would: straight in the database, behind the back of the
            # project object this request has already loaded (which still says "active").
            session.execute(
                text("UPDATE projects SET status = 'archived' WHERE id = :id"),
                {"id": project.id},
            )
            return real(session, **kwargs)

        monkeypatch.setattr(service, "_claim_once", archived_meanwhile)

        response = claim(client, project)

        assert refusal(response) == (409, "project_not_active")
        db.expire_all()
        assert db.execute(select(Assignment.id)).all() == []
        assert [item.slots_taken for item in db.execute(select(Item)).scalars()] == [0, 0]

    def test_the_settings_are_final(
        self, as_user: ClientFactory, owner: User, project: Project, db: Session
    ) -> None:
        archive(as_user, owner, project)

        response = as_user(owner).patch(
            f"{API}/projects/{project.id}", json={"name": "Renamed", "lease_minutes": 5}
        )

        assert refusal(response) == ARCHIVED
        db.refresh(project)
        assert (project.name != "Renamed", project.lease_minutes != 5) == (True, True)

    def test_the_wording_of_a_criterion_is_final(
        self,
        as_user: ClientFactory,
        owner: User,
        project: Project,
        rubric: list[Criterion],
        db: Session,
    ) -> None:
        archive(as_user, owner, project)
        criterion = rubric[0]
        before = criterion.title

        response = as_user(owner).patch(
            f"{API}/projects/{project.id}/criteria/{criterion.id}", json={"title": "Reworded"}
        )

        assert refusal(response) == ARCHIVED
        db.refresh(criterion)
        assert criterion.title == before

    def test_the_wording_can_still_be_edited_while_the_project_is_active(
        self, as_user: ClientFactory, owner: User, project: Project, rubric: list[Criterion]
    ) -> None:
        response = as_user(owner).patch(
            f"{API}/projects/{project.id}/criteria/{rubric[0].id}", json={"title": "Reworded"}
        )

        assert response.status_code == 200
        assert response.json()["title"] == "Reworded"


class TestWhatAnArchivedProjectStillAllows:
    def test_everything_can_still_be_read(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
    ) -> None:
        client = as_user(rita)
        mine = claimed(client, project)
        client.post(assignment_url(mine["id"], "submit"), json={"scores": scores_for(mine)})
        archive(as_user, owner, project)

        assert client.get(assignment_url(mine["id"])).json()["status"] == "submitted"
        history = client.get(f"{API}/projects/{project.id}/assignments/mine")
        assert [row["id"] for row in history.json()["items"]] == [mine["id"]]
        summary = client.get(f"{API}/projects/{project.id}/queue/summary").json()
        assert (summary["available_to_me"], summary["submitted_by_me"]) == (0, 1)
        assert as_user(owner).get(f"{API}/projects/{project.id}/items").status_code == 200

    def test_access_can_still_be_managed(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        owner: User,
        rita: User,
        project: Project,
    ) -> None:
        """Who may read an archived project is not part of what was archived: an owner can
        still let an auditor in, or take someone out who has left."""
        auditor = make_user(display_name="Ada Auditor")
        archive(as_user, owner, project)
        client = as_user(owner)
        members = f"{API}/projects/{project.id}/members"

        added = client.post(members, json={"email": auditor.email, "role": "adjudicator"})
        removed = client.delete(f"{members}/{rita.id}")

        assert (added.status_code, removed.status_code) == (201, 204)


class TestAReviewerWhoIsNoLongerOne:
    """QA observation M2-D12: their claim used to hold its slot until the lease ran out."""

    def test_removing_a_reviewer_ends_their_claim_at_once(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        ravi: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        hers, his = claimed(as_user(rita), project), claimed(as_user(ravi), project)

        removed = as_user(owner).delete(f"{API}/projects/{project.id}/members/{rita.id}")

        assert removed.status_code == 204
        assert assignment_row(db, hers["id"]).status == "expired"
        # Only hers: the other reviewer of the same item keeps working.
        assert assignment_row(db, his["id"]).status == "claimed"
        assert item_row(db, hers["item"]["id"]).slots_taken == 1

    def test_a_reviewer_made_adjudicator_gives_their_item_up(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        mine = claimed(as_user(rita), project)

        changed = as_user(owner).patch(
            f"{API}/projects/{project.id}/members/{rita.id}", json={"role": "adjudicator"}
        )

        assert changed.status_code == 200
        assert assignment_row(db, mine["id"]).status == "expired"
        assert item_row(db, mine["item"]["id"]).slots_taken == 0

    def test_a_reviewer_who_is_put_back_gets_their_draft_back(
        self,
        as_user: ClientFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        clock: FakeClock,
    ) -> None:
        client, admin = as_user(rita), as_user(owner)
        mine = claimed(client, project)
        client.put(assignment_url(mine["id"], "draft"), json={"comment": "Half done."})
        members = f"{API}/projects/{project.id}/members"
        admin.delete(f"{members}/{rita.id}")
        assert (
            client.put(assignment_url(mine["id"], "draft"), json={"comment": "more"}).status_code
            == 404
        )

        admin.post(members, json={"email": rita.email, "role": "reviewer"})
        again = claimed(client, project)

        assert again["item"]["id"] == mine["item"]["id"]
        assert again["draft"]["comment"] == "Half done."
        assert again["draft_recovered"] is True

    def test_removing_an_owner_touches_no_claim(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        owner: User,
        rita: User,
        project: Project,
        items: list[Item],
        db: Session,
    ) -> None:
        second = make_user(display_name="Otto Owner")
        client = as_user(owner)
        members = f"{API}/projects/{project.id}/members"
        client.post(members, json={"email": second.email, "role": "owner"})
        mine = claimed(as_user(rita), project)

        assert client.delete(f"{members}/{second.id}").status_code == 204

        assert assignment_row(db, mine["id"]).status == "claimed"
