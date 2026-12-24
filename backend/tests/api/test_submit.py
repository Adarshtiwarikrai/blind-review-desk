"""Submitting a review: validation, what is stored, and where the item goes next
(docs/SPEC.md section 3.5.2)."""

from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Assignment, Criterion, FinalScore, Item, Project, Score, User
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
def rosa(make_user: UserFactory) -> User:
    return make_user(display_name="Rosa Reviewer")


@pytest.fixture
def project(
    make_project: ProjectFactory, owner: User, rita: User, ravi: User, rosa: User
) -> Project:
    return make_project(owner, status="active", reviewers=(rita, ravi, rosa))


@pytest.fixture
def rubric(db: Session, project: Project) -> list[Criterion]:
    """accuracy (ordinal 1..5, weight 1), fluency (ordinal 1..5, weight 2) and verdict (nominal
    0..2, weight 1, rationale required)."""
    return add_rubric(db, project)


@pytest.fixture
def item(db: Session, project: Project, owner: User, rubric: list[Criterion]) -> Item:
    (only,) = add_items(db, project, owner, 1)
    return only


def submit(client: TestClient, assignment: dict[str, Any], body: Any) -> Any:
    return client.post(assignment_url(assignment["id"], "submit"), json=body)


def review(
    client: TestClient, project: Project, comment: str = "", **values: int
) -> dict[str, Any]:
    """Claim the next item and submit a complete review of it."""
    assignment = claimed(client, project)
    response = submit(
        client, assignment, {"scores": scores_for(assignment, **values), "comment": comment}
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def stats_version(db: Session, project: Project) -> int:
    return db.execute(select(Project.stats_version).where(Project.id == project.id)).scalar_one()


def stored_scores(db: Session, item: Item) -> list[tuple[int, int, int, str]]:
    return [
        (row.reviewer_id, row.criterion_id, row.value, row.rationale)
        for row in db.execute(
            select(Score).where(Score.item_id == item.id).order_by(Score.id)
        ).scalars()
    ]


def final_scores(db: Session, item: Item) -> dict[int, tuple[int, str, int | None]]:
    return {
        row.criterion_id: (row.value, row.source, row.adjudicator_id)
        for row in db.execute(select(FinalScore).where(FinalScore.item_id == item.id)).scalars()
    }


@pytest.mark.usefixtures("item")
class TestSubmit:
    def test_stores_the_scores_and_closes_the_assignment(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        rubric: list[Criterion],
        item: Item,
        db: Session,
        clock: FakeClock,
    ) -> None:
        accuracy, fluency, verdict = rubric
        client = as_user(rita)
        mine = claimed(client, project)
        scores = {
            str(accuracy.id): {"value": 4, "rationale": ""},
            str(fluency.id): {"value": 5, "rationale": "  Reads well.  "},
            str(verdict.id): {"value": 1, "rationale": "One wrong date."},
        }
        before = stats_version(db, project)

        clock.advance(minutes=3, seconds=20.9)
        response = submit(client, mine, {"scores": scores, "comment": "Check the date."})

        assert response.status_code == 200
        stored = scores | {str(fluency.id): {"value": 5, "rationale": "Reads well."}}
        assert response.json() == mine | {
            "status": "submitted",
            "lease_seconds_remaining": 0,
            "submitted_at": clock().isoformat().replace("+00:00", "Z"),
            "draft": {"scores": stored, "comment": "Check the date."},
        }
        assert stored_scores(db, item) == [
            (rita.id, accuracy.id, 4, ""),
            (rita.id, fluency.id, 5, "Reads well."),
            (rita.id, verdict.id, 1, "One wrong date."),
        ]
        row = assignment_row(db, mine["id"])
        assert (row.status, row.submitted_at, row.duration_seconds) == ("submitted", clock(), 200)
        assert row.comment == "Check the date."
        # One of the two reviews the item needs: it stays open, with its slot still taken.
        reviewed = item_row(db, item.id)
        assert (reviewed.status, reviewed.slots_taken, reviewed.submitted_count) == ("open", 1, 1)
        assert reviewed.disagreement is None
        assert final_scores(db, item) == {}
        assert stats_version(db, project) == before + 1

    def test_the_submitted_review_stays_readable_by_its_reviewer(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        submitted = review(client, project, comment="Done.", accuracy=3)

        read = client.get(assignment_url(submitted["id"]))

        assert read.status_code == 200
        assert read.json() == submitted
        assert read.json()["item"]["model_label"] is None

    def test_the_comment_is_optional(
        self, as_user: ClientFactory, rita: User, project: Project, db: Session
    ) -> None:
        client = as_user(rita)
        mine = claimed(client, project)

        response = submit(client, mine, {"scores": scores_for(mine)})

        assert response.status_code == 200
        assert assignment_row(db, mine["id"]).comment == ""

    def test_the_reviewer_can_claim_the_next_item_straight_away(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        item: Item,
        db: Session,
    ) -> None:
        (second,) = add_items(db, project, owner, 1)
        client = as_user(rita)

        first = review(client, project)
        following = claimed(client, project)

        assert (first["item"]["id"], following["item"]["id"]) == (item.id, second.id)

    def test_every_submit_bumps_the_stats_version(
        self, as_user: ClientFactory, rita: User, ravi: User, project: Project, db: Session
    ) -> None:
        before = stats_version(db, project)

        review(as_user(rita), project)
        review(as_user(ravi), project)

        assert stats_version(db, project) == before + 2

    def test_the_number_of_queries_does_not_depend_on_the_size_of_the_rubric(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
        queries: QueryCounter,
    ) -> None:
        large = make_project(owner, status="active", reviewers=(rita,), reviews_per_item=1)
        for position in range(1, 13):
            add_criterion(db, large, position=position)
        add_items(db, large, owner, 1)
        small = make_project(owner, status="active", reviewers=(rita,), reviews_per_item=1)
        add_criterion(db, small)
        add_items(db, small, owner, 1)
        client = as_user(rita)
        few, many = claimed(client, small), claimed(client, large)

        queries.reset()
        submit(client, few, {"scores": scores_for(few)})
        with_one_criterion = queries.count
        queries.reset()
        response = submit(client, many, {"scores": scores_for(many)})

        assert response.status_code == 200
        assert queries.count == with_one_criterion
        assert db.execute(select(func.count()).select_from(FinalScore)).scalar_one() == 13


@pytest.mark.usefixtures("item")
class TestValidation:
    @pytest.fixture
    def client(self, as_user: ClientFactory, rita: User) -> TestClient:
        return as_user(rita)

    @pytest.fixture
    def mine(self, client: TestClient, project: Project) -> dict[str, Any]:
        return claimed(client, project)

    def details(self, response: Any) -> list[dict[str, str]]:
        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        found: list[dict[str, str]] = response.json()["error"]["details"]
        return found

    def test_every_problem_gets_its_own_entry_in_rubric_order(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        accuracy, fluency, verdict = rubric

        response = submit(
            client,
            mine,
            {
                "scores": {
                    str(accuracy.id): {"value": 6, "rationale": ""},
                    str(verdict.id): {"value": 3, "rationale": "   "},
                    "424242": {"value": 1, "rationale": ""},
                },
                "comment": "",
            },
        )

        assert self.details(response) == [
            {"field": f"scores.{accuracy.id}.value", "issue": "must be a whole number from 1 to 5"},
            {"field": f"scores.{fluency.id}.value", "issue": "is required"},
            {"field": f"scores.{verdict.id}.value", "issue": "must be a whole number from 0 to 2"},
            {"field": f"scores.{verdict.id}.rationale", "issue": "is required"},
            {"field": "scores.424242", "issue": "no such criterion"},
        ]

    def test_a_refused_review_stores_nothing_and_can_be_corrected(
        self,
        client: TestClient,
        mine: dict[str, Any],
        rubric: list[Criterion],
        project: Project,
        item: Item,
        db: Session,
    ) -> None:
        before = stats_version(db, project)
        scores = scores_for(mine)
        scores[str(rubric[2].id)]["rationale"] = ""

        refused = submit(client, mine, {"scores": scores, "comment": "x"})

        assert [detail["field"] for detail in self.details(refused)] == [
            f"scores.{rubric[2].id}.rationale"
        ]
        row = assignment_row(db, mine["id"])
        assert (row.status, row.submitted_at, row.draft, row.comment) == ("claimed", None, {}, "")
        assert stored_scores(db, item) == []
        assert item_row(db, item.id).submitted_count == 0
        assert stats_version(db, project) == before

        scores[str(rubric[2].id)]["rationale"] = "Now with a reason."
        assert submit(client, mine, {"scores": scores, "comment": "x"}).status_code == 200

    @pytest.mark.parametrize("value", [0, 6, -1, 32768, 10**30])
    def test_a_value_off_the_scale_is_422(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion], value: int
    ) -> None:
        scores = scores_for(mine)
        scores[str(rubric[0].id)]["value"] = value

        response = submit(client, mine, {"scores": scores})

        assert self.details(response) == [
            {"field": f"scores.{rubric[0].id}.value", "issue": "must be a whole number from 1 to 5"}
        ]

    @pytest.mark.parametrize("value", [1, 5])
    def test_both_ends_of_the_scale_are_accepted(
        self, client: TestClient, mine: dict[str, Any], value: int
    ) -> None:
        response = submit(client, mine, {"scores": scores_for(mine, accuracy=value)})

        assert response.status_code == 200

    @pytest.mark.parametrize("value", [None, "3", 2.5, 3.0, True, [3]])
    def test_a_value_that_is_not_an_integer_is_422(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion], value: object
    ) -> None:
        scores = scores_for(mine)
        scores[str(rubric[0].id)]["value"] = value

        response = submit(client, mine, {"scores": scores})

        fields = {detail["field"] for detail in self.details(response)}
        assert fields == {f"scores.{rubric[0].id}.value"}

    def test_a_score_without_a_value_is_422(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        scores = scores_for(mine)
        del scores[str(rubric[0].id)]["value"]

        response = submit(client, mine, {"scores": scores})

        assert [detail["field"] for detail in self.details(response)] == [
            f"scores.{rubric[0].id}.value"
        ]

    def test_a_rationale_is_only_required_where_the_criterion_says_so(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        scores = {
            str(criterion.id): {"value": criterion.scale_min}
            for criterion in rubric
            if not criterion.rationale_required
        }
        scores[str(rubric[2].id)] = {"value": 0, "rationale": "\t\n "}

        response = submit(client, mine, {"scores": scores})

        assert self.details(response) == [
            {"field": f"scores.{rubric[2].id}.rationale", "issue": "is required"}
        ]

    @pytest.mark.parametrize(
        ("change", "field"),
        [
            ({"comment": "c" * 4001}, "comment"),
            ({"rationale": "r" * 2001}, "scores.{ref}.rationale"),
            ({"note": "extra"}, "scores.{ref}.note"),
            ({"submitted_by": 1}, "submitted_by"),
        ],
    )
    def test_text_limits_and_unknown_fields_are_422(
        self,
        client: TestClient,
        mine: dict[str, Any],
        rubric: list[Criterion],
        change: dict[str, Any],
        field: str,
    ) -> None:
        ref = str(rubric[0].id)
        body: dict[str, Any] = {"scores": scores_for(mine), "comment": ""}
        if field.startswith("scores."):
            body["scores"][ref] |= change
        else:
            body |= change

        response = submit(client, mine, body)

        assert [detail["field"] for detail in self.details(response)] == [
            field.replace("{ref}", ref)
        ]

    def test_the_longest_rationale_and_comment_are_accepted(
        self, client: TestClient, mine: dict[str, Any], rubric: list[Criterion]
    ) -> None:
        scores = scores_for(mine)
        scores[str(rubric[2].id)]["rationale"] = "r" * 2000

        response = submit(client, mine, {"scores": scores, "comment": "c" * 4000})

        assert response.status_code == 200

    @pytest.mark.parametrize("body", [{}, {"comment": "no scores"}, {"scores": None}, []])
    def test_scores_are_required(self, client: TestClient, mine: dict[str, Any], body: Any) -> None:
        response = submit(client, mine, body)

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_a_body_that_is_not_json_is_400(self, client: TestClient, mine: dict[str, Any]) -> None:
        response = client.post(
            assignment_url(mine["id"], "submit"),
            content=b"{not json",
            headers={"Content-Type": "application/json"},
        )

        assert (response.status_code, error_code(response)) == (400, "malformed_request")


class TestRouting:
    """What happens when the last review an item needs comes in."""

    def test_reviewers_who_agree_resolve_the_item_by_consensus(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        rubric: list[Criterion],
        item: Item,
        db: Session,
    ) -> None:
        accuracy, fluency, verdict = rubric

        review(as_user(rita), project, accuracy=4, fluency=5, verdict=1)
        review(as_user(ravi), project, accuracy=4, fluency=5, verdict=1)

        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("resolved", Decimal("0.0000"))
        assert (routed.slots_taken, routed.submitted_count) == (2, 2)
        assert final_scores(db, item) == {
            accuracy.id: (4, "consensus", None),
            fluency.id: (5, "consensus", None),
            verdict.id: (1, "consensus", None),
        }

    def test_a_small_difference_within_the_threshold_resolves_to_the_lower_median(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        rubric: list[Criterion],
        item: Item,
        db: Session,
        clock: FakeClock,
    ) -> None:
        accuracy, fluency, verdict = rubric

        review(as_user(rita), project, accuracy=4, fluency=3, verdict=2)
        clock.advance(minutes=5)
        review(as_user(ravi), project, accuracy=2, fluency=3, verdict=2)

        # accuracy: ((4 - 2) / 4)^2 = 0.25 with weight 1 of 4 in total.
        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("resolved", Decimal("0.0625"))
        assert final_scores(db, item) == {
            accuracy.id: (2, "consensus", None),
            fluency.id: (3, "consensus", None),
            verdict.id: (2, "consensus", None),
        }
        decided = db.execute(
            select(FinalScore.decided_at).where(FinalScore.item_id == item.id)
        ).scalars()
        assert set(decided) == {clock()}

    def test_a_disagreement_beyond_the_threshold_goes_to_adjudication(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        project: Project,
        item: Item,
        db: Session,
    ) -> None:
        review(as_user(rita), project, accuracy=1, fluency=1, verdict=0)
        review(as_user(ravi), project, accuracy=5, fluency=4, verdict=0)

        # accuracy 1 * 1.0 + fluency 2 * (3/4)^2 + verdict 1 * 0, over a weight of 4.
        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("needs_adjudication", Decimal("0.5313"))
        assert final_scores(db, item) == {}

    def test_a_disagreement_exactly_on_the_threshold_resolves(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        db: Session,
    ) -> None:
        project = make_project(
            owner,
            status="active",
            reviewers=(rita, ravi),
            adjudication_threshold=Decimal("0.250"),
        )
        add_criterion(db, project)
        (item,) = add_items(db, project, owner, 1)

        review(as_user(rita), project, criterion_1=2)
        review(as_user(ravi), project, criterion_1=4)

        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("resolved", Decimal("0.2500"))

    def test_a_nominal_criterion_without_a_majority_needs_adjudication_whatever_the_threshold(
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
            owner,
            status="active",
            reviewers=(rita, ravi, rosa),
            reviews_per_item=3,
            adjudication_threshold=Decimal("1.000"),
        )
        add_rubric(db, project)
        (item,) = add_items(db, project, owner, 1)

        for user, verdict in ((rita, 0), (ravi, 1), (rosa, 2)):
            assert item_row(db, item.id).status == "open"
            review(as_user(user), project, accuracy=3, fluency=3, verdict=verdict)

        # A three-way split: disagreement 1 on a criterion that weighs 1 of 4.
        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("needs_adjudication", Decimal("0.2500"))
        assert final_scores(db, item) == {}

    def test_a_nominal_majority_of_two_out_of_three_is_a_consensus(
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
            owner,
            status="active",
            reviewers=(rita, ravi, rosa),
            reviews_per_item=3,
            adjudication_threshold=Decimal("0.500"),
        )
        rubric = add_rubric(db, project)
        (item,) = add_items(db, project, owner, 1)

        for user, accuracy, verdict in ((rita, 5, 2), (ravi, 1, 0), (rosa, 2, 2)):
            review(as_user(user), project, accuracy=accuracy, fluency=3, verdict=verdict)

        routed = item_row(db, item.id)
        assert routed.status == "resolved"
        assert final_scores(db, item) == {
            rubric[0].id: (2, "consensus", None),
            rubric[1].id: (3, "consensus", None),
            rubric[2].id: (2, "consensus", None),
        }

    def test_a_project_with_one_review_per_item_resolves_on_the_first_submit(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        owner: User,
        db: Session,
    ) -> None:
        project = make_project(
            owner,
            status="active",
            reviewers=(rita,),
            reviews_per_item=1,
            adjudication_threshold=Decimal("0.000"),
        )
        rubric = add_rubric(db, project)
        (item,) = add_items(db, project, owner, 1)

        review(as_user(rita), project, accuracy=5, fluency=1, verdict=2)

        routed = item_row(db, item.id)
        assert (routed.status, routed.disagreement) == ("resolved", Decimal("0.0000"))
        assert final_scores(db, item) == {
            rubric[0].id: (5, "consensus", None),
            rubric[1].id: (1, "consensus", None),
            rubric[2].id: (2, "consensus", None),
        }

    def test_the_number_of_reviews_is_the_items_own_not_the_projects_current_setting(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        rubric: list[Criterion],
        db: Session,
    ) -> None:
        (single,) = add_items(db, project, owner, 1, reviews_needed=1)

        review(as_user(rita), project)

        assert item_row(db, single.id).status == "resolved"

    @pytest.mark.usefixtures("item")
    def test_a_routed_item_is_never_handed_out_again(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        rosa: User,
        project: Project,
    ) -> None:
        review(as_user(rita), project)
        review(as_user(ravi), project)

        assert claim(as_user(rosa), project).status_code == 204

    def test_reviews_of_other_items_do_not_leak_into_the_computation(
        self,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        project: Project,
        item: Item,
        db: Session,
    ) -> None:
        (other,) = add_items(db, project, owner, 1)
        rita_client, ravi_client = as_user(rita), as_user(ravi)

        review(rita_client, project, accuracy=1)
        review(ravi_client, project, accuracy=1)
        review(rita_client, project, accuracy=5)
        review(ravi_client, project, accuracy=5)

        assert item_row(db, item.id).disagreement == Decimal("0.0000")
        assert item_row(db, other.id).disagreement == Decimal("0.0000")


@pytest.mark.usefixtures("rubric")
class TestLease:
    def test_submitting_after_the_lease_ran_out_is_refused_and_the_item_goes_on(
        self,
        as_user: ClientFactory,
        make_project: ProjectFactory,
        rita: User,
        ravi: User,
        owner: User,
        db: Session,
        clock: FakeClock,
    ) -> None:
        """Milestone 2 acceptance 2, with the clock injected instead of a sleep."""
        project = make_project(owner, status="active", reviewers=(rita, ravi), reviews_per_item=1)
        add_criterion(db, project)
        (item,) = add_items(db, project, owner, 2)[:1]
        rita_client, ravi_client = as_user(rita), as_user(ravi)
        abandoned = claimed(rita_client, project)
        assert abandoned["item"]["id"] == item.id

        clock.advance(minutes=30, seconds=1)
        late = submit(rita_client, abandoned, {"scores": scores_for(abandoned)})

        assert (late.status_code, error_code(late)) == (409, "lease_expired")
        assert db.execute(select(func.count()).select_from(Score)).scalar_one() == 0
        assert item_row(db, item.id).submitted_count == 0

        # The item is claimable again by another reviewer...
        taken_over = claimed(ravi_client, project)
        assert taken_over["item"]["id"] == item.id
        assert assignment_row(db, abandoned["id"]).status == "expired"
        # ...and the original reviewer may claim again once that reviewer has let it go.
        assert ravi_client.post(assignment_url(taken_over["id"], "release")).status_code == 204
        again = claimed(rita_client, project)
        assert again["item"]["id"] == item.id
        assert again["id"] != abandoned["id"]
        assert submit(rita_client, again, {"scores": scores_for(again)}).status_code == 200
        assert item_row(db, item.id).status == "resolved"

    def test_the_original_reviewer_may_reclaim_their_own_lapsed_item_and_finish_it(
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

        clock.advance(hours=1)
        refused = submit(client, first, {"scores": scores_for(first)})
        second = claimed(client, project)
        accepted = submit(client, second, {"scores": scores_for(second)})

        assert error_code(refused) == "lease_expired"
        assert (second["item"]["id"], accepted.status_code) == (item.id, 200)
        rows = db.execute(
            select(Assignment.status).where(Assignment.item_id == item.id).order_by(Assignment.id)
        ).scalars()
        assert list(rows) == ["expired", "submitted"]
        assert item_row(db, item.id).slots_taken == 1

    def test_a_submit_just_inside_the_lease_counts(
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

        clock.advance(minutes=30)
        response = submit(client, mine, {"scores": scores_for(mine)})

        assert response.status_code == 200
        assert assignment_row(db, mine["id"]).duration_seconds == 1800

    def test_a_heartbeat_keeps_a_long_review_submittable(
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

        for _ in range(3):
            clock.advance(minutes=25)
            assert client.post(assignment_url(mine["id"], "heartbeat")).status_code == 200
        response = submit(client, mine, {"scores": scores_for(mine)})

        assert response.status_code == 200
        assert assignment_row(db, mine["id"]).duration_seconds == 75 * 60

    def test_submitting_twice_stores_the_review_once(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        rubric: list[Criterion],
        db: Session,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        body = {"scores": scores_for(mine), "comment": ""}
        before = stats_version(db, project)

        first = submit(client, mine, body)
        second = submit(client, mine, body)

        assert first.status_code == 200
        assert (second.status_code, error_code(second)) == (409, "assignment_closed")
        assert len(stored_scores(db, item)) == len(rubric)
        assert item_row(db, item.id).submitted_count == 1
        assert stats_version(db, project) == before + 1

    def test_a_released_assignment_cannot_be_submitted(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        client.post(assignment_url(mine["id"], "release"))

        response = submit(client, mine, {"scores": scores_for(mine)})

        assert (response.status_code, error_code(response)) == (409, "assignment_closed")
        assert stored_scores(db, item) == []

    def test_work_in_flight_can_be_finished_after_the_project_is_archived(
        self,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        project: Project,
        db: Session,
    ) -> None:
        (item,) = add_items(db, project, owner, 1)
        client = as_user(rita)
        mine = claimed(client, project)
        project.status = "archived"
        db.commit()

        response = submit(client, mine, {"scores": scores_for(mine)})

        # Archiving stops new claims (409 project_not_active); it does not throw away a review
        # that was already under way.
        assert response.status_code == 200
        assert item_row(db, item.id).submitted_count == 1
        assert error_code(claim(client, project)) == "project_not_active"

    def test_a_late_submit_is_checked_for_the_lease_before_its_content(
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

        clock.advance(hours=1)
        response = submit(client, mine, {"scores": {}})

        # An incomplete review after the lease: the client must re-claim, not fix fields.
        assert (response.status_code, error_code(response)) == (409, "lease_expired")
