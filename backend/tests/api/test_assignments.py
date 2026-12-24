"""Claiming items and reading assignments (docs/SPEC.md sections 3.4 and 3.5.1)."""

import json
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import Assignment, Criterion, Project, ProjectMember, User
from app.repos import assignments as assignments_repo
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
    CSRF,
    ClientFactory,
    FakeClock,
    ProjectFactory,
    QueryCounter,
    UserFactory,
    add_criterion,
    add_items,
    error_code,
)

ASSIGNMENT_KEYS = {
    "id",
    "project_id",
    "status",
    "lease_expires_at",
    "lease_seconds_remaining",
    "claimed_at",
    "submitted_at",
    "item",
    "criteria",
    "draft",
    "skipped_before",
    "draft_recovered",
}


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
def rosa(make_user: UserFactory) -> User:
    return make_user(display_name="Rosa Reviewer")


@pytest.fixture
def adjudicator(make_user: UserFactory) -> User:
    return make_user(display_name="Adele Adjudicator")


@pytest.fixture
def project(
    make_project: ProjectFactory, owner: User, rita: User, ravi: User, rosa: User, adjudicator: User
) -> Project:
    return make_project(
        owner, status="active", reviewers=(rita, ravi, rosa), adjudicators=(adjudicator,)
    )


@pytest.fixture
def rubric(db: Session, project: Project) -> list[Criterion]:
    return add_rubric(db, project)


def statuses(db: Session, project: Project) -> list[str]:
    return list(
        db.execute(
            select(Assignment.status)
            .where(Assignment.project_id == project.id)
            .order_by(Assignment.id)
        ).scalars()
    )


class TestClaimAccess:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        response = claim(api, project)

        assert (response.status_code, error_code(response)) == (401, "unauthenticated")

    def test_without_the_csrf_header_is_403(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        client.headers.pop(next(iter(CSRF)))

        response = claim(client, project)

        assert (response.status_code, error_code(response)) == (403, "csrf_header_missing")

    @pytest.mark.parametrize("role", ["owner", "adjudicator"])
    def test_members_who_are_not_reviewers_get_403(
        self, as_user: ClientFactory, project: Project, role: str, request: pytest.FixtureRequest
    ) -> None:
        response = claim(as_user(request.getfixturevalue(role)), project)

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_non_member_gets_404(
        self, as_user: ClientFactory, make_user: UserFactory, project: Project
    ) -> None:
        response = claim(as_user(make_user()), project)

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_an_admin_reads_every_project_but_does_not_review_in_it(
        self, as_user: ClientFactory, make_user: UserFactory, project: Project
    ) -> None:
        response = claim(as_user(make_user(is_admin=True)), project)

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_a_project_id_that_is_not_a_positive_integer_is_422(
        self, as_user: ClientFactory, rita: User
    ) -> None:
        response = as_user(rita).post("/api/v1/projects/0/assignments/claim")

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    @pytest.mark.parametrize("status", ["draft", "archived"])
    def test_only_an_active_project_hands_out_items(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        rita: User,
        db: Session,
        status: str,
    ) -> None:
        project = make_project(owner, status=status, reviewers=(rita,))
        add_criterion(db, project)
        add_items(db, project, owner, 1)

        response = claim(as_user(rita), project)

        assert (response.status_code, error_code(response)) == (409, "project_not_active")
        assert statuses(db, project) == []


@pytest.mark.usefixtures("rubric")
class TestClaim:
    def test_hands_out_the_item_with_the_rubric_an_empty_draft_and_a_lease(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        rubric: list[Criterion],
        db: Session,
        clock: FakeClock,
    ) -> None:
        (item,) = add_items(db, project, owner, 1, metadata_={"topic": "sport"})

        response = claim(as_user(rita), project)

        assert response.status_code == 200
        body = response.json()
        assert set(body) == ASSIGNMENT_KEYS
        assert body["project_id"] == project.id
        assert body["status"] == "claimed"
        assert body["submitted_at"] is None
        assert body["claimed_at"] == clock().isoformat().replace("+00:00", "Z")
        assert body["lease_expires_at"] == (clock() + timedelta(minutes=30)).isoformat().replace(
            "+00:00", "Z"
        )
        assert body["item"] == {
            "id": item.id,
            "external_id": "item-00000",
            "prompt": "Summarise the article.",
            "response": "A summary.",
            "model_label": None,
            "metadata": {"topic": "sport"},
        }
        assert [criterion["id"] for criterion in body["criteria"]] == [c.id for c in rubric]
        assert body["criteria"][2] == {
            "id": rubric[2].id,
            "position": 3,
            "key": "verdict",
            "title": "Criterion 3",
            "description": "",
            "kind": "nominal",
            "scale_min": 0,
            "scale_max": 2,
            "labels": [
                {"value": 0, "label": "Publish"},
                {"value": 1, "label": "Edit"},
                {"value": 2, "label": "Reject"},
            ],
            "weight": 1.0,
            "rationale_required": True,
        }
        assert body["draft"] == {"scores": {}, "comment": ""}

        row = assignment_row(db, body["id"])
        assert (row.item_id, row.reviewer_id, row.status) == (item.id, rita.id, "claimed")
        assert item_row(db, item.id).slots_taken == 1

    def test_the_lease_follows_the_project_setting(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        owner: User,
        rita: User,
        db: Session,
        clock: FakeClock,
    ) -> None:
        project = make_project(owner, status="active", reviewers=(rita,), lease_minutes=5)
        add_criterion(db, project)
        add_items(db, project, owner, 1)

        body = claimed(as_user(rita), project)

        assert assignment_row(db, body["id"]).lease_expires_at == clock() + timedelta(minutes=5)

    def test_higher_priority_first_then_lowest_id(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        rosa: User,
        owner: User,
        db: Session,
    ) -> None:
        project = make_project(
            owner, status="active", reviewers=(rita, ravi, rosa), reviews_per_item=1
        )
        add_criterion(db, project)
        low = add_items(db, project, owner, 2)
        (urgent,) = add_items(db, project, owner, 1, priority=10)

        order = [claimed(as_user(user), project)["item"]["id"] for user in (rita, ravi, rosa)]

        assert order == [urgent.id, low[0].id, low[1].id]

    def test_claiming_again_returns_the_same_assignment_and_takes_no_second_slot(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        items = add_items(db, project, owner, 3)
        client = as_user(rita)

        first = claimed(client, project)
        second = claimed(client, project)

        assert second == first
        assert statuses(db, project) == ["claimed"]
        assert [item_row(db, item.id).slots_taken for item in items] == [1, 0, 0]

    def test_an_item_is_shared_until_it_has_the_reviewers_it_needs(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        rosa: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        first, second = add_items(db, project, owner, 2)

        got = [claimed(as_user(user), project)["item"]["id"] for user in (rita, ravi, rosa)]

        # reviews_per_item is 2: the third reviewer moves on to the next item.
        assert got == [first.id, first.id, second.id]
        assert (item_row(db, first.id).slots_taken, item_row(db, second.id).slots_taken) == (2, 1)

    def test_nothing_claimable_is_204_with_an_empty_body(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        response = claim(as_user(rita), project)

        assert response.status_code == 204
        assert response.content == b""

    def test_full_and_closed_items_are_not_handed_out(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        add_items(db, project, owner, 1, slots_taken=2)
        add_items(db, project, owner, 1, status="needs_adjudication", slots_taken=2)
        add_items(db, project, owner, 1, status="resolved", slots_taken=2, submitted_count=2)

        assert claim(as_user(rita), project).status_code == 204

    def test_a_reviewer_never_gets_an_item_they_already_reviewed(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        (reviewed,) = add_items(db, project, owner, 1)
        db.add(
            Assignment(
                item_id=reviewed.id,
                project_id=project.id,
                reviewer_id=rita.id,
                status="submitted",
                lease_expires_at=reviewed.created_at,
                submitted_at=reviewed.created_at,
            )
        )
        reviewed.slots_taken = reviewed.submitted_count = 1
        db.commit()
        client = as_user(rita)

        # The reviewed item still has a free slot, but not for this reviewer.
        assert claim(client, project).status_code == 204
        (fresh,) = add_items(db, project, owner, 1)

        assert claimed(client, project)["item"]["id"] == fresh.id
        assert item_row(db, reviewed.id).slots_taken == 1

    def test_items_of_another_project_are_never_handed_out(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 1)

        assert claim(as_user(rita), project).status_code == 204

    def test_a_reviewer_may_hold_one_claim_in_each_project(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 1)
        add_items(db, project, owner, 1)
        client = as_user(rita)

        here, there = claimed(client, project), claimed(client, other)

        assert here["id"] != there["id"]
        assert (here["project_id"], there["project_id"]) == (project.id, other.id)

    def test_the_number_of_queries_does_not_depend_on_the_size_of_the_queue_or_rubric(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        add_items(db, project, owner, 1)
        large = make_project(owner, status="active", reviewers=(ravi,))
        for position in range(1, 9):
            add_criterion(db, large, position=position)
        add_items(db, large, owner, 40)
        small_client, large_client = as_user(rita), as_user(ravi)

        queries.reset()
        claimed(small_client, project)
        small = queries.count
        queries.reset()
        claimed(large_client, large)

        assert queries.count == small


@pytest.mark.usefixtures("rubric")
class TestBlindReview:
    def test_a_blind_project_never_sends_the_model_label_to_a_reviewer(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        add_items(db, project, owner, 1, model_label="secret-model")
        client = as_user(rita)

        claim_response = claim(client, project)
        read_response = client.get(assignment_url(claim_response.json()["id"]))

        assert claim_response.json()["item"]["model_label"] is None
        assert read_response.json()["item"]["model_label"] is None
        assert "secret-model" not in claim_response.text + read_response.text

    def test_a_project_that_is_not_blind_shows_the_label(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        db: Session,
    ) -> None:
        project = make_project(owner, status="active", reviewers=(rita,), blind_model_labels=False)
        add_criterion(db, project)
        add_items(db, project, owner, 1, model_label="atlas-2")
        client = as_user(rita)

        body = claimed(client, project)

        assert body["item"]["model_label"] == "atlas-2"
        assert client.get(assignment_url(body["id"])).json()["item"]["model_label"] == "atlas-2"


@pytest.mark.usefixtures("rubric")
class TestLeaseReclaim:
    def test_an_abandoned_item_returns_to_the_pool_for_another_reviewer(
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
        (item,) = add_items(db, project, owner, 1)
        abandoned = claimed(as_user(rita), project)
        assert claim(as_user(ravi), project).status_code == 204

        clock.advance(minutes=30, seconds=1)
        taken_over = claimed(as_user(ravi), project)

        assert taken_over["item"]["id"] == item.id
        assert taken_over["id"] != abandoned["id"]
        assert statuses(db, project) == ["expired", "claimed"]
        assert item_row(db, item.id).slots_taken == 1

    def test_a_lease_that_ends_exactly_now_is_still_held(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 2)
        client = as_user(rita)
        first = claimed(client, project)

        clock.advance(minutes=30)

        assert claimed(client, project)["id"] == first["id"]
        assert statuses(db, project) == ["claimed"]

    def test_the_original_reviewer_may_claim_the_item_again_after_their_lease_ran_out(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        first = claimed(client, project)

        clock.advance(minutes=31)
        second = claimed(client, project)

        assert second["id"] != first["id"]
        assert second["item"]["id"] == item.id
        assert second["lease_expires_at"] > first["lease_expires_at"]
        assert statuses(db, project) == ["expired", "claimed"]
        assert item_row(db, item.id).slots_taken == 1
        assert client.get(assignment_url(first["id"])).json()["status"] == "expired"

    def test_every_lapsed_claim_of_the_project_is_reclaimed_at_once(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        rosa: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        shared, single = add_items(db, project, owner, 2)
        single.status = "resolved"
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 1)
        db.commit()
        elsewhere = claimed(as_user(rita), other)
        claimed(as_user(rita), project)
        claimed(as_user(ravi), project)
        assert item_row(db, shared.id).slots_taken == 2

        clock.advance(hours=2)
        rosas = claimed(as_user(rosa), project)

        # Both lapsed claims on the shared item are closed and both slots come back, in the
        # same transaction that hands the item to the third reviewer.
        assert rosas["item"]["id"] == shared.id
        assert statuses(db, project) == ["expired", "expired", "claimed"]
        assert item_row(db, shared.id).slots_taken == 1
        # Leases of another project are not this claim's business.
        assert assignment_row(db, elsewhere["id"]).status == "claimed"

    def test_an_item_that_was_fully_claimed_is_only_freed_by_expiry(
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
        claimed(as_user(rita), project)

        clock.advance(minutes=29)

        assert claim(as_user(ravi), project).status_code == 204
        assert statuses(db, project) == ["claimed"]


@pytest.mark.usefixtures("rubric")
class TestClaimConflict:
    """The unique indexes are the last line of defence: a violation is retried once."""

    def test_a_violation_is_retried_and_the_retry_wins(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        add_items(db, project, owner, 1)
        real, calls = assignments_repo.take_next, []

        def flaky(session: Session, **arguments: object) -> int | None:
            calls.append(arguments)
            if len(calls) == 1:
                raise IntegrityError("INSERT", {}, Exception("uq_assign_one_active"))
            return real(session, **arguments)  # type: ignore[arg-type]

        monkeypatch.setattr(assignments_repo, "take_next", flaky)

        response = claim(as_user(rita), project)

        assert response.status_code == 200
        assert len(calls) == 2
        assert statuses(db, project) == ["claimed"]

    def test_a_second_violation_is_409_and_claims_nothing(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)

        def always(session: Session, **arguments: object) -> int | None:
            raise IntegrityError("INSERT", {}, Exception("uq_assign_one_active"))

        monkeypatch.setattr(assignments_repo, "take_next", always)

        response = claim(as_user(rita), project)

        assert (response.status_code, error_code(response)) == (409, "claim_conflict")
        assert statuses(db, project) == []
        assert item_row(db, item.id).slots_taken == 0

    def test_the_database_refuses_a_second_live_claim_by_the_same_reviewer(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        first, second = add_items(db, project, owner, 2)
        claimed(as_user(rita), project)

        with pytest.raises(IntegrityError, match="uq_assign_one_active"):
            db.execute(
                Assignment.__table__.insert().values(
                    item_id=second.id,
                    project_id=project.id,
                    reviewer_id=rita.id,
                    status="claimed",
                    lease_expires_at=second.created_at,
                )
            )
        db.rollback()

        assert first.id != second.id
        assert db.execute(select(func.count()).select_from(Assignment)).scalar_one() == 1


@pytest.mark.usefixtures("rubric")
class TestReadAssignment:
    def test_signed_out_is_401(self, api: TestClient) -> None:
        response = api.get(assignment_url(1))

        assert (response.status_code, error_code(response)) == (401, "unauthenticated")

    def test_the_assignee_reads_it_with_the_saved_draft(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        body = claimed(client, project)
        row = assignment_row(db, body["id"])
        row.draft = {"7": {"value": 3, "rationale": "Mostly right."}}
        row.comment = "Check the date."
        db.commit()

        response = client.get(assignment_url(body["id"]))

        assert response.status_code == 200
        assert response.json() == body | {
            "draft": {
                "scores": {"7": {"value": 3, "rationale": "Mostly right."}},
                "comment": "Check the date.",
            }
        }

    def test_another_reviewers_assignment_is_404(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        add_items(db, project, owner, 1, prompt="Only for the assignee")
        body = claimed(as_user(rita), project)

        response = as_user(ravi).get(assignment_url(body["id"]))

        assert (response.status_code, error_code(response)) == (404, "not_found")
        assert "Only for the assignee" not in response.text

    @pytest.mark.parametrize("who", ["owner", "adjudicator", "admin", "outsider"])
    def test_nobody_but_the_assignee_can_read_it(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        who: str,
        request: pytest.FixtureRequest,
    ) -> None:
        add_items(db, project, owner, 1)
        body = claimed(as_user(rita), project)
        user = (
            make_user(is_admin=who == "admin")
            if who in ("admin", "outsider")
            else request.getfixturevalue(who)
        )

        response = as_user(user).get(assignment_url(body["id"]))

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_an_assignment_that_does_not_exist_is_404(
        self, as_user: ClientFactory, rita: User
    ) -> None:
        response = as_user(rita).get(assignment_url(2**40))

        assert (response.status_code, error_code(response)) == (404, "not_found")

    @pytest.mark.parametrize("bad_id", ["0", "-1", "abc", str(2**63)])
    def test_an_id_that_is_not_a_positive_bigint_is_422(
        self, as_user: ClientFactory, rita: User, bad_id: str
    ) -> None:
        response = as_user(rita).get(f"/api/v1/assignments/{bad_id}")

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_a_reviewer_removed_from_the_project_loses_their_assignment(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        body = claimed(client, project)
        db.query(ProjectMember).filter_by(project_id=project.id, user_id=rita.id).delete()
        db.commit()

        response = client.get(assignment_url(body["id"]))

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_a_member_who_is_no_longer_a_reviewer_gets_403(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        body = claimed(client, project)
        db.query(ProjectMember).filter_by(project_id=project.id, user_id=rita.id).update(
            {"role": "adjudicator"}
        )
        db.commit()

        response = client.get(assignment_url(body["id"]))

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_it_stays_readable_after_the_lease_has_passed(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        body = claimed(client, project)

        clock.advance(hours=3)
        response = client.get(assignment_url(body["id"]))

        # Nobody has claimed since, so the row still says 'claimed'; the lease tells the truth.
        assert response.status_code == 200
        assert response.json() == body | {"lease_seconds_remaining": 0}

    def test_reading_costs_the_same_whatever_the_size_of_the_rubric(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        add_items(db, project, owner, 1)
        large = make_project(owner, status="active", reviewers=(rita,))
        for position in range(1, 13):
            add_criterion(db, large, position=position)
        add_items(db, large, owner, 1)
        client = as_user(rita)
        small_id, large_id = claimed(client, project)["id"], claimed(client, large)["id"]

        queries.reset()
        client.get(assignment_url(small_id))
        small = queries.count
        queries.reset()
        client.get(assignment_url(large_id))

        assert queries.count == small


COMPLETE_REVIEW = "a complete review of the assignment"

# Every call that changes an assignment: (method, action, body).
CHANGES: list[tuple[str, str, dict[str, Any] | str | None]] = [
    ("put", "draft", {"scores": {}, "comment": ""}),
    ("post", "heartbeat", None),
    ("post", "release", None),
    ("post", "submit", COMPLETE_REVIEW),
]
CHANGE_IDS = [action for _, action, _ in CHANGES]


def change(
    client: TestClient,
    assignment: dict[str, Any],
    method: str,
    action: str,
    body: dict[str, Any] | str | None,
) -> Any:
    if body == COMPLETE_REVIEW:
        body = {"scores": scores_for(assignment), "comment": ""}
    return client.request(method, assignment_url(assignment["id"], action), json=body)


@pytest.mark.usefixtures("rubric")
@pytest.mark.parametrize(("method", "action", "body"), CHANGES, ids=CHANGE_IDS)
class TestChangesAreForTheAssigneeWhileTheLeaseRuns:
    @pytest.fixture
    def mine(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> dict[str, Any]:
        add_items(db, project, owner, 1)
        return claimed(as_user(rita), project)

    def test_signed_out_is_401(
        self, api: TestClient, mine: dict[str, Any], method: str, action: str, body: Any
    ) -> None:
        response = change(api, mine, method, action, body)

        assert (response.status_code, error_code(response)) == (401, "unauthenticated")

    def test_without_the_csrf_header_is_403(
        self,
        as_user: ClientFactory,
        rita: User,
        mine: dict[str, Any],
        method: str,
        action: str,
        body: Any,
    ) -> None:
        client = as_user(rita)
        client.headers.pop(next(iter(CSRF)))

        response = change(client, mine, method, action, body)

        assert (response.status_code, error_code(response)) == (403, "csrf_header_missing")

    @pytest.mark.parametrize("who", ["ravi", "owner", "adjudicator", "admin"])
    def test_anyone_else_gets_404_and_changes_nothing(
        self,
        as_user: ClientFactory,
        make_user: UserFactory,
        mine: dict[str, Any],
        db: Session,
        method: str,
        action: str,
        body: Any,
        who: str,
        request: pytest.FixtureRequest,
    ) -> None:
        user = make_user(is_admin=True) if who == "admin" else request.getfixturevalue(who)
        before = assignment_row(db, mine["id"])
        snapshot = (before.status, before.lease_expires_at, before.draft, before.comment)

        response = change(as_user(user), mine, method, action, body)

        assert (response.status_code, error_code(response)) == (404, "not_found")
        after = assignment_row(db, mine["id"])
        assert (after.status, after.lease_expires_at, after.draft, after.comment) == snapshot

    def test_a_reviewer_removed_from_the_project_gets_404(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        mine: dict[str, Any],
        db: Session,
        method: str,
        action: str,
        body: Any,
    ) -> None:
        db.query(ProjectMember).filter_by(project_id=project.id, user_id=rita.id).delete()
        db.commit()

        response = change(as_user(rita), mine, method, action, body)

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_a_member_who_is_no_longer_a_reviewer_gets_403(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        mine: dict[str, Any],
        db: Session,
        method: str,
        action: str,
        body: Any,
    ) -> None:
        db.query(ProjectMember).filter_by(project_id=project.id, user_id=rita.id).update(
            {"role": "owner"}
        )
        db.commit()

        response = change(as_user(rita), mine, method, action, body)

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_an_id_that_is_not_a_positive_integer_is_422(
        self, as_user: ClientFactory, rita: User, method: str, action: str, body: Any
    ) -> None:
        response = change(as_user(rita), {"id": 0, "criteria": []}, method, action, body)

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_after_the_lease_has_passed_it_is_409_lease_expired(
        self,
        as_user: ClientFactory,
        rita: User,
        mine: dict[str, Any],
        db: Session,
        clock: FakeClock,
        method: str,
        action: str,
        body: Any,
    ) -> None:
        client = as_user(rita)
        clock.advance(minutes=30, seconds=1)

        response = change(client, mine, method, action, body)

        assert (response.status_code, error_code(response)) == (409, "lease_expired")
        # Nothing brings the lease back, and the slot is only freed by the next claim.
        row = assignment_row(db, mine["id"])
        assert (row.status, row.lease_expires_at.isoformat()) == (
            "claimed",
            mine["lease_expires_at"].replace("Z", "+00:00"),
        )
        assert item_row(db, mine["item"]["id"]).slots_taken == 1

    def test_on_the_last_instant_of_the_lease_it_still_works(
        self,
        as_user: ClientFactory,
        rita: User,
        mine: dict[str, Any],
        clock: FakeClock,
        method: str,
        action: str,
        body: Any,
    ) -> None:
        client = as_user(rita)
        clock.advance(minutes=30)

        assert change(client, mine, method, action, body).is_success

    def test_once_the_item_was_reclaimed_it_is_409_lease_expired(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        mine: dict[str, Any],
        db: Session,
        clock: FakeClock,
        method: str,
        action: str,
        body: Any,
    ) -> None:
        client = as_user(rita)
        clock.advance(hours=1)
        claimed(as_user(ravi), project)
        assert assignment_row(db, mine["id"]).status == "expired"

        response = change(client, mine, method, action, body)

        assert (response.status_code, error_code(response)) == (409, "lease_expired")

    @pytest.mark.parametrize("status", ["submitted", "released"])
    def test_a_closed_assignment_is_409_assignment_closed(
        self,
        as_user: ClientFactory,
        rita: User,
        mine: dict[str, Any],
        db: Session,
        clock: FakeClock,
        method: str,
        action: str,
        body: Any,
        status: str,
    ) -> None:
        assignment_row(db, mine["id"]).status = status
        db.commit()
        # Closed wins over the lease: the assignment did not expire, it was finished.
        clock.advance(hours=1)

        response = change(as_user(rita), mine, method, action, body)

        assert (response.status_code, error_code(response)) == (409, "assignment_closed")
        assert assignment_row(db, mine["id"]).status == status


@pytest.mark.usefixtures("rubric")
class TestDraft:
    @pytest.fixture
    def client(self, as_user: ClientFactory, rita: User) -> TestClient:
        return as_user(rita)

    @pytest.fixture
    def mine(
        self, client: TestClient, owner: User, project: Project, db: Session
    ) -> dict[str, Any]:
        add_items(db, project, owner, 1)
        return claimed(client, project)

    def save(self, client: TestClient, mine: dict[str, Any], body: Any) -> Any:
        return client.put(assignment_url(mine["id"], "draft"), json=body)

    def test_saves_a_partial_draft_and_returns_the_assignment(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        accuracy, fluency, _ = rubric
        draft = {
            "scores": {
                str(accuracy.id): {"value": 4, "rationale": "One wrong date."},
                str(fluency.id): {"value": None, "rationale": ""},
            },
            "comment": "Half done.",
        }

        response = self.save(client, mine, draft)

        assert response.status_code == 200
        assert response.json() == mine | {"draft": draft}
        assert client.get(assignment_url(mine["id"])).json()["draft"] == draft

    def test_value_and_rationale_default_to_not_scored(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        response = self.save(client, mine, {"scores": {str(rubric[0].id): {}}})

        assert response.json()["draft"] == {
            "scores": {str(rubric[0].id): {"value": None, "rationale": ""}},
            "comment": "",
        }

    def test_each_save_replaces_the_whole_draft(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        first = {str(rubric[0].id): {"value": 2, "rationale": "x"}}
        second = {str(rubric[1].id): {"value": 5, "rationale": ""}}
        self.save(client, mine, {"scores": first, "comment": "first"})

        self.save(client, mine, {"scores": second})

        assert client.get(assignment_url(mine["id"])).json()["draft"] == {
            "scores": second,
            "comment": "",
        }

    def test_an_empty_body_clears_the_draft(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        self.save(client, mine, {"scores": {str(rubric[0].id): {"value": 2}}, "comment": "x"})

        response = self.save(client, mine, {})

        assert response.status_code == 200
        assert response.json()["draft"] == {"scores": {}, "comment": ""}

    def test_saving_does_not_extend_the_lease(
        self, client: TestClient, mine: dict[str, Any], clock: FakeClock
    ) -> None:
        clock.advance(minutes=10)

        response = self.save(client, mine, {"comment": "still here"})

        assert response.json()["lease_expires_at"] == mine["lease_expires_at"]

    def test_the_longest_rationale_and_comment_are_accepted(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        response = self.save(
            client,
            mine,
            {
                "scores": {str(rubric[0].id): {"value": 1, "rationale": "r" * 2000}},
                "comment": "c" * 4000,
            },
        )

        assert response.status_code == 200

    def test_every_problem_is_reported_against_its_field(
        self,
        client: TestClient,
        mine: dict[str, Any],
        rubric: list[Criterion],
        db: Session,
    ) -> None:
        accuracy, fluency, verdict = rubric

        response = self.save(
            client,
            mine,
            {
                "scores": {
                    str(accuracy.id): {"value": 6, "rationale": ""},
                    str(fluency.id): {"value": 0, "rationale": ""},
                    str(verdict.id): {"value": 3, "rationale": ""},
                    "999999": {"value": 1, "rationale": ""},
                    "accuracy": {"value": 1, "rationale": ""},
                },
                "comment": "",
            },
        )

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        assert response.json()["error"]["details"] == [
            {"field": f"scores.{accuracy.id}.value", "issue": "must be a whole number from 1 to 5"},
            {"field": f"scores.{fluency.id}.value", "issue": "must be a whole number from 1 to 5"},
            {"field": f"scores.{verdict.id}.value", "issue": "must be a whole number from 0 to 2"},
            {"field": "scores.999999", "issue": "no such criterion"},
            {"field": "scores.accuracy", "issue": "no such criterion"},
        ]
        assert assignment_row(db, mine["id"]).draft == {}

    def test_a_criterion_of_another_project_is_not_in_this_rubric(
        self,
        client: TestClient,
        mine: dict[str, Any],
        make_project: ProjectFactory,
        owner: User,
        db: Session,
    ) -> None:
        foreign = add_criterion(db, make_project(owner))

        response = self.save(client, mine, {"scores": {str(foreign.id): {"value": 3}}})

        assert response.status_code == 422
        assert response.json()["error"]["details"] == [
            {"field": f"scores.{foreign.id}", "issue": "no such criterion"}
        ]

    @pytest.mark.parametrize("value", ["3", 2.5, 3.0, True, [3], {"n": 3}])
    def test_a_value_that_is_not_an_integer_is_422(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion], value: object
    ) -> None:
        ref = str(rubric[0].id)

        response = self.save(client, mine, {"scores": {ref: {"value": value}}})

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        fields = {detail["field"] for detail in response.json()["error"]["details"]}
        assert fields == {f"scores.{ref}.value"}

    @pytest.mark.parametrize(
        ("body", "field"),
        [
            ({"comment": "c" * 4001}, "comment"),
            (
                {"scores": {"{ref}": {"value": 1, "rationale": "r" * 2001}}},
                "scores.{ref}.rationale",
            ),
            ({"scores": {"{ref}": {"value": 1, "note": "x"}}}, "scores.{ref}.note"),
            ({"scores": {"{ref}": 3}}, "scores.{ref}"),
            ({"scores": [1, 2]}, "scores"),
            ({"scores": {"": {"value": 1}}}, "scores."),
            ({"scores": {"1\u0000": {"value": 1}}}, "scores"),
            ({"comment": None}, "comment"),
            ({"submit": True}, "submit"),
        ],
    )
    def test_a_malformed_draft_is_422_on_the_offending_field(
        self,
        client: TestClient,
        mine: dict[str, Any],
        rubric: list[Criterion],
        body: dict[str, Any],
        field: str,
    ) -> None:
        ref = str(rubric[0].id)
        body = json.loads(json.dumps(body).replace("{ref}", ref))

        response = self.save(client, mine, body)

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        fields = [detail["field"] for detail in response.json()["error"]["details"]]
        assert field.replace("{ref}", ref) in fields

    def test_more_scores_than_a_rubric_can_have_is_422(
        self, client: TestClient, mine: dict[str, Any]
    ) -> None:
        scores = {str(number): {"value": 1} for number in range(1, 52)}

        response = self.save(client, mine, {"scores": scores})

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_a_body_that_is_not_json_is_400(self, client: TestClient, mine: dict[str, Any]) -> None:
        response = client.put(
            assignment_url(mine["id"], "draft"),
            content=b"{not json",
            headers={"Content-Type": "application/json"},
        )

        assert (response.status_code, error_code(response)) == (400, "malformed_request")

    def test_the_draft_survives_the_end_of_the_lease(
        self,
        client: TestClient,
        mine: dict[str, Any],
        rubric: list[Criterion],
        clock: FakeClock,
    ) -> None:
        draft = {
            "scores": {str(rubric[0].id): {"value": 3, "rationale": "kept"}},
            "comment": "kept too",
        }
        self.save(client, mine, draft)

        clock.advance(hours=2)
        refused = self.save(client, mine, {"comment": "too late"})
        read = client.get(assignment_url(mine["id"]))

        assert error_code(refused) == "lease_expired"
        assert read.status_code == 200
        assert read.json()["draft"] == draft


@pytest.mark.usefixtures("rubric")
class TestHeartbeat:
    def test_moves_the_lease_to_now_plus_the_lease_length_and_nothing_else(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)

        clock.advance(minutes=20)
        response = client.post(assignment_url(mine["id"], "heartbeat"))

        assert response.status_code == 200
        assert response.json() == mine | {
            "lease_expires_at": (clock() + timedelta(minutes=30)).isoformat().replace("+00:00", "Z")
        }
        assert assignment_row(db, mine["id"]).lease_expires_at == clock() + timedelta(minutes=30)
        assert item_row(db, mine["item"]["id"]).slots_taken == 1

    def test_a_heartbeat_keeps_the_item_out_of_the_pool(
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
        client = as_user(rita)
        mine = claimed(client, project)

        clock.advance(minutes=25)
        client.post(assignment_url(mine["id"], "heartbeat"))
        clock.advance(minutes=25)

        assert claim(as_user(ravi), project).status_code == 204
        assert claimed(client, project)["id"] == mine["id"]

    def test_it_uses_the_lease_length_the_project_has_now(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        project.lease_minutes = 90
        db.commit()

        client.post(assignment_url(mine["id"], "heartbeat"))

        assert assignment_row(db, mine["id"]).lease_expires_at == clock() + timedelta(minutes=90)


@pytest.mark.usefixtures("rubric")
class TestRelease:
    def test_closes_the_assignment_and_frees_the_slot(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)

        response = client.post(assignment_url(mine["id"], "release"))

        assert response.status_code == 204
        assert response.content == b""
        assert assignment_row(db, mine["id"]).status == "released"
        assert item_row(db, item.id).slots_taken == 0
        assert client.get(assignment_url(mine["id"])).json()["status"] == "released"

    def test_the_item_goes_to_the_next_reviewer(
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
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        assert claim(as_user(ravi), project).status_code == 204

        client.post(assignment_url(mine["id"], "release"))

        assert claimed(as_user(ravi), project)["item"]["id"] == item.id
        assert statuses(db, project) == ["released", "claimed"]

    def test_releasing_keeps_the_draft_on_the_closed_assignment(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        rubric: list[Criterion],
        db: Session,
    ) -> None:
        add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        draft = {"scores": {str(rubric[0].id): {"value": 2, "rationale": ""}}, "comment": "skip"}
        client.put(assignment_url(mine["id"], "draft"), json=draft)

        client.post(assignment_url(mine["id"], "release"))

        assert client.get(assignment_url(mine["id"])).json()["draft"] == draft

    def test_a_released_item_is_claimable_again_by_the_same_reviewer(
        self, as_user: ClientFactory, rita: User, owner: User, project: Project, db: Session
    ) -> None:
        # Section 3.5.1 only keeps a reviewer away from items they hold or have submitted, so
        # a release puts the item back in front of them. A new assignment with an empty draft.
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        first = claimed(client, project)
        client.post(assignment_url(first["id"], "release"))

        second = claimed(client, project)

        assert second["id"] != first["id"]
        assert second["item"]["id"] == item.id
        assert second["draft"] == {"scores": {}, "comment": ""}
        assert statuses(db, project) == ["released", "claimed"]
        assert item_row(db, item.id).slots_taken == 1

    def test_releasing_twice_is_409_and_frees_one_slot_only(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        claimed(as_user(ravi), project)

        first = client.post(assignment_url(mine["id"], "release"))
        second = client.post(assignment_url(mine["id"], "release"))

        assert first.status_code == 204
        assert (second.status_code, error_code(second)) == (409, "assignment_closed")
        assert item_row(db, item.id).slots_taken == 1


def mine_url(project: Project) -> str:
    return f"/api/v1/projects/{project.id}/assignments/mine"


def reviewed(client: TestClient, project: Project) -> dict[str, Any]:
    """Claim the next item and submit a complete review of it."""
    assignment = claimed(client, project)
    response = client.post(
        assignment_url(assignment["id"], "submit"), json={"scores": scores_for(assignment)}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


@pytest.mark.usefixtures("rubric")
class TestMine:
    def test_signed_out_is_401(self, api: TestClient, project: Project) -> None:
        response = api.get(mine_url(project))

        assert (response.status_code, error_code(response)) == (401, "unauthenticated")

    @pytest.mark.parametrize("role", ["owner", "adjudicator"])
    def test_members_who_are_not_reviewers_get_403(
        self, as_user: ClientFactory, project: Project, role: str, request: pytest.FixtureRequest
    ) -> None:
        response = as_user(request.getfixturevalue(role)).get(mine_url(project))

        assert (response.status_code, error_code(response)) == (403, "forbidden")

    def test_non_member_gets_404(
        self, as_user: ClientFactory, make_user: UserFactory, project: Project
    ) -> None:
        response = as_user(make_user()).get(mine_url(project))

        assert (response.status_code, error_code(response)) == (404, "not_found")

    def test_no_reviews_yet(self, as_user: ClientFactory, rita: User, project: Project) -> None:
        response = as_user(rita).get(mine_url(project))

        assert response.status_code == 200
        assert response.json() == {"items": [], "next_cursor": None}

    def test_lists_only_the_callers_submitted_reviews_of_this_project_newest_first(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        other = make_project(owner, status="active", reviewers=(rita,))
        add_criterion(db, other)
        add_items(db, other, owner, 1)
        add_items(db, project, owner, 5, model_label="secret-model")
        rita_client, ravi_client = as_user(rita), as_user(ravi)

        first = reviewed(rita_client, project)
        clock.advance(minutes=1)
        reviewed(ravi_client, project)
        reviewed(rita_client, other)
        clock.advance(minutes=1)
        second = reviewed(rita_client, project)
        clock.advance(minutes=1)
        released = claimed(rita_client, project)
        rita_client.post(assignment_url(released["id"], "release"))
        claimed(rita_client, project)

        response = rita_client.get(mine_url(project))

        assert response.json() == {
            "items": [
                {
                    "id": second["id"],
                    "item": {
                        "id": second["item"]["id"],
                        "external_id": second["item"]["external_id"],
                    },
                    "submitted_at": second["submitted_at"],
                },
                {
                    "id": first["id"],
                    "item": {
                        "id": first["item"]["id"],
                        "external_id": first["item"]["external_id"],
                    },
                    "submitted_at": first["submitted_at"],
                },
            ],
            "next_cursor": None,
        }
        assert "secret-model" not in response.text

    def test_walking_by_cursor_yields_every_review_once_newest_first(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        clock: FakeClock,
    ) -> None:
        add_items(db, project, owner, 9)
        client = as_user(rita)
        done = []
        for number in range(7):
            # Two pairs share a timestamp, so the id has to break the tie.
            if number not in (2, 5):
                clock.advance(seconds=30)
            done.append(reviewed(client, project)["id"])

        seen: list[int] = []
        cursor: str | None = None
        pages = 0
        while True:
            params: dict[str, str | int] = {"limit": 2} | ({"cursor": cursor} if cursor else {})
            page = client.get(mine_url(project), params=params).json()
            seen += [row["id"] for row in page["items"]]
            pages += 1
            cursor = page["next_cursor"]
            if cursor is None:
                break
            if pages == 2:
                # Reviews finished during the walk are newer than the cursor: they neither
                # repeat a row nor hide one.
                clock.advance(seconds=30)
                reviewed(client, project)

        assert seen == list(reversed(done))
        assert pages == 4

    def test_a_page_costs_the_same_number_of_queries_whatever_its_size(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        add_items(db, project, owner, 12)
        client = as_user(rita)
        for _ in range(12):
            reviewed(client, project)

        queries.reset()
        client.get(mine_url(project), params={"limit": 1})
        small = queries.count
        queries.reset()
        page = client.get(mine_url(project), params={"limit": 12}).json()

        assert len(page["items"]) == 12
        assert queries.count == small

    @pytest.mark.parametrize(
        "cursor",
        ["garbage", "WzFd", "WyJ5ZXN0ZXJkYXkiLDFd", "WyIyMDI2LTAzLTAxVDA5OjMwOjAwIiw3XQ"],
        ids=["not-base64-json", "id-only", "not-a-date", "naive-date"],
    )
    def test_a_cursor_that_is_not_ours_is_400(
        self, as_user: ClientFactory, rita: User, project: Project, cursor: str
    ) -> None:
        response = as_user(rita).get(mine_url(project), params={"cursor": cursor})

        assert (response.status_code, error_code(response)) == (400, "invalid_cursor")

    @pytest.mark.parametrize("limit", [0, 101, "many"])
    def test_a_limit_outside_1_to_100_is_422(
        self, as_user: ClientFactory, rita: User, project: Project, limit: object
    ) -> None:
        response = as_user(rita).get(mine_url(project), params={"limit": limit})

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
