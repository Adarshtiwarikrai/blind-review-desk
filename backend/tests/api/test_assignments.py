"""Claiming items and reading assignments (docs/SPEC.md sections 3.4 and 3.5.1)."""

from datetime import timedelta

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
    "claimed_at",
    "submitted_at",
    "item",
    "criteria",
    "draft",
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
        assert response.json() == body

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
