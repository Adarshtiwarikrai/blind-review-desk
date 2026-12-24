"""Milestone 2 integration check: the review API as the web app actually calls it.

The review workspace was built against MSW mocks and thirteen documented assumptions
(docs/frontend.md, "Assumptions about the review API") before these endpoints existed. The tests
below replay the requests `frontend/src/api/hooks/{queue,assignments}.ts` sends and pin what the
pages read from the answers, so a change on either side that breaks the other fails here.

Tests marked ``xfail(strict=True)`` assert the correct behaviour for a defect of the M2
integration report (`M2-D<n>`); they turn red when the defect is fixed: remove the marker then.
"""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models import Criterion, Project, User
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
    UserFactory,
    add_items,
    error_code,
)

SECRET_LABEL = "zz-secret-model-label"

# What the pages read (frontend/src/api/types.ts `Assignment`, and the shapes beside the hooks).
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
ITEM_KEYS = {"id", "external_id", "prompt", "response", "model_label", "metadata"}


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
def admin(make_user: UserFactory) -> User:
    return make_user(display_name="Ada Admin", is_admin=True)


@pytest.fixture
def outsider(make_user: UserFactory) -> User:
    return make_user(display_name="Nora Nonmember")


@pytest.fixture
def project(
    make_project: ProjectFactory, owner: User, rita: User, ravi: User, adjudicator: User
) -> Project:
    return make_project(
        owner,
        status="active",
        reviewers=(rita, ravi),
        adjudicators=(adjudicator,),
        reviews_per_item=2,
    )


@pytest.fixture
def rubric(db: Session, project: Project) -> list[Criterion]:
    return add_rubric(db, project)


@pytest.fixture
def items(db: Session, project: Project, owner: User, rubric: list[Criterion]) -> None:
    add_items(db, project, owner, 4, model_label=SECRET_LABEL)


def web_app_draft(assignment: dict[str, Any], **values: int | None) -> dict[str, Any]:
    """The draft body exactly as the workspace sends it: every criterion, always
    (frontend/src/features/review/draft.ts `toDraftInput`)."""
    return {
        "scores": {
            str(criterion["id"]): {"value": values.get(criterion["key"]), "rationale": ""}
            for criterion in assignment["criteria"]
        },
        "comment": "",
    }


@pytest.mark.usefixtures("items")
class TestWhatTheWorkspaceReads:
    def test_summary_has_the_three_fields_and_null_for_no_active_assignment(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        url = f"{API}/projects/{project.id}/queue/summary"

        assert client.get(url).json() == {
            "available_to_me": 4,
            "submitted_by_me": 0,
            "active_assignment_id": None,
        }
        held = claimed(client, project)
        assert client.get(url).json() == {
            "available_to_me": 3,
            "submitted_by_me": 0,
            "active_assignment_id": held["id"],
        }

    def test_claim_answers_the_assignment_shape_and_is_idempotent(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)

        first = claimed(client, project)
        again = claimed(client, project)

        assert set(first) == ASSIGNMENT_KEYS
        assert set(first["item"]) == ITEM_KEYS
        assert first["draft"] == {"scores": {}, "comment": ""}
        assert (first["status"], first["submitted_at"]) == ("claimed", None)
        # A second claim neither hands out another item nor extends the lease.
        assert (again["id"], again["lease_expires_at"]) == (first["id"], first["lease_expires_at"])

    def test_an_empty_queue_is_204_without_a_body(
        self, as_user: ClientFactory, rita: User, make_project: ProjectFactory, owner: User
    ) -> None:
        empty = make_project(owner, status="active", reviewers=(rita,))

        response = claim(as_user(rita), empty)

        assert (response.status_code, response.content) == (204, b"")

    def test_the_draft_the_web_app_sends_is_stored_and_does_not_move_the_lease(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        clock.advance(minutes=3)

        response = client.put(
            assignment_url(held["id"], "draft"), json=web_app_draft(held, accuracy=4)
        )

        assert response.status_code == 200
        body = response.json()
        assert set(body) == ASSIGNMENT_KEYS
        # Unscored criteria travel as `value: null` and come back the same way.
        assert sorted(body["draft"]["scores"]) == sorted(
            str(criterion["id"]) for criterion in held["criteria"]
        )
        assert body["lease_expires_at"] == held["lease_expires_at"]

    def test_heartbeat_answers_the_new_end_of_the_lease(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        clock.advance(minutes=10)

        # The web app sends no body.
        response = client.post(assignment_url(held["id"], "heartbeat"))

        assert response.status_code == 200
        assert set(response.json()) == ASSIGNMENT_KEYS
        assert response.json()["lease_expires_at"] > held["lease_expires_at"]

    def test_submit_stores_the_scores_and_keeps_them_readable_in_the_draft(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        scores = scores_for(held, accuracy=4)

        response = client.post(
            assignment_url(held["id"], "submit"), json={"scores": scores, "comment": "Fine."}
        )
        read = client.get(assignment_url(held["id"]))

        assert response.status_code == 200
        assert read.json()["status"] == "submitted"
        assert read.json()["submitted_at"] is not None
        assert read.json()["draft"] == {"scores": scores, "comment": "Fine."}

    def test_submit_reports_problems_on_the_fields_the_form_knows(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        by_key = {criterion["key"]: str(criterion["id"]) for criterion in held["criteria"]}
        scores = scores_for(held)
        scores[by_key["accuracy"]]["value"] = 9
        scores[by_key["verdict"]]["rationale"] = " \n\t "
        del scores[by_key["fluency"]]
        scores["987654"] = {"value": 1, "rationale": ""}

        response = client.post(
            assignment_url(held["id"], "submit"), json={"scores": scores, "comment": ""}
        )

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        assert {detail["field"] for detail in response.json()["error"]["details"]} == {
            f"scores.{by_key['accuracy']}.value",
            f"scores.{by_key['fluency']}.value",
            f"scores.{by_key['verdict']}.rationale",
            # The form has no field for this one; the page shows it above the buttons.
            "scores.987654",
        }

    def test_a_comment_that_is_too_long_is_reported_on_the_comment_field(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)

        response = client.post(
            assignment_url(held["id"], "submit"),
            json={"scores": scores_for(held), "comment": "x" * 4001},
        )

        assert response.status_code == 422
        assert [detail["field"] for detail in response.json()["error"]["details"]] == ["comment"]

    def test_release_is_204_and_the_history_row_has_what_the_list_reads(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        first = claimed(client, project)
        client.post(assignment_url(first["id"], "submit"), json={"scores": scores_for(first)})
        second = claimed(client, project)

        released = client.post(assignment_url(second["id"], "release"))
        history = client.get(f"{API}/projects/{project.id}/assignments/mine")

        assert (released.status_code, released.content) == (204, b"")
        assert history.json()["next_cursor"] is None
        (row,) = history.json()["items"]
        assert set(row) == {"id", "item", "submitted_at"}
        assert row["id"] == first["id"]
        assert row["item"] == {"id": first["item"]["id"], "external_id": "item-00000"}


@pytest.mark.usefixtures("items")
class TestTheRecoveryDialogCanTellWhatHappened:
    """Assumption 11: `lease_expired` once the lease has passed, `assignment_closed` for a review
    that is over; the assignment stays readable so the client can tell 'submitted' from 'lost'."""

    @pytest.mark.parametrize(
        ("method", "action"),
        [("put", "draft"), ("post", "heartbeat"), ("post", "release"), ("post", "submit")],
    )
    def test_every_write_after_the_lease_passed_is_lease_expired_and_the_draft_stays_readable(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        clock: FakeClock,
        method: str,
        action: str,
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        client.put(assignment_url(held["id"], "draft"), json=web_app_draft(held, accuracy=2))
        clock.advance(minutes=project.lease_minutes, seconds=1)
        body = {"scores": scores_for(held)} if action in {"draft", "submit"} else None

        response = getattr(client, method)(assignment_url(held["id"], action), json=body)
        read = client.get(assignment_url(held["id"]))

        assert (response.status_code, error_code(response)) == (409, "lease_expired")
        assert read.status_code == 200
        by_key = {criterion["key"]: str(criterion["id"]) for criterion in held["criteria"]}
        assert read.json()["draft"]["scores"][by_key["accuracy"]]["value"] == 2

    @pytest.mark.parametrize("ending", ["submit", "release"])
    def test_a_review_that_is_over_is_assignment_closed_and_its_status_says_how(
        self, as_user: ClientFactory, rita: User, project: Project, ending: str
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        client.post(assignment_url(held["id"], ending), json={"scores": scores_for(held)})

        refused = [
            client.put(assignment_url(held["id"], "draft"), json=web_app_draft(held)),
            client.post(assignment_url(held["id"], "heartbeat")),
            client.post(assignment_url(held["id"], "release")),
            client.post(assignment_url(held["id"], "submit"), json={"scores": scores_for(held)}),
        ]

        assert {(r.status_code, error_code(r)) for r in refused} == {(409, "assignment_closed")}
        expected = "submitted" if ending == "submit" else "released"
        assert client.get(assignment_url(held["id"])).json()["status"] == expected

    def test_a_well_formed_body_on_an_expired_lease_is_409_before_422(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        clock.advance(minutes=project.lease_minutes, seconds=1)

        response = client.post(assignment_url(held["id"], "submit"), json={"scores": {}})

        assert (response.status_code, error_code(response)) == (409, "lease_expired")


@pytest.mark.usefixtures("items")
class TestWhoGetsWhat:
    def routes(self, project: Project, assignment_id: int) -> list[tuple[str, str]]:
        return [
            ("get", f"{API}/projects/{project.id}/queue/summary"),
            ("post", f"{API}/projects/{project.id}/assignments/claim"),
            ("get", f"{API}/projects/{project.id}/assignments/mine"),
            ("get", assignment_url(assignment_id)),
            ("put", assignment_url(assignment_id, "draft")),
            ("post", assignment_url(assignment_id, "heartbeat")),
            ("post", assignment_url(assignment_id, "release")),
            ("post", assignment_url(assignment_id, "submit")),
        ]

    def answers(self, client: TestClient, project: Project, assignment_id: int) -> list[int]:
        return [
            # A well-formed body everywhere: a malformed one is 422 before anything else.
            getattr(client, method)(
                url, **({} if method == "get" else {"json": {"scores": {}}})
            ).status_code
            for method, url in self.routes(project, assignment_id)
        ]

    def test_every_review_route_by_role_with_another_reviewers_assignment(
        self,
        api: TestClient,
        as_user: ClientFactory,
        rita: User,
        ravi: User,
        owner: User,
        adjudicator: User,
        admin: User,
        outsider: User,
        project: Project,
    ) -> None:
        held = claimed(as_user(rita), project)["id"]

        # summary, claim, mine, then the five calls on Rita's assignment
        assert self.answers(api, project, held) == [401] * 8
        assert self.answers(as_user(owner), project, held) == [403, 403, 403] + [404] * 5
        assert self.answers(as_user(adjudicator), project, held) == [403, 403, 403] + [404] * 5
        assert self.answers(as_user(admin), project, held) == [200, 403, 200] + [404] * 5
        assert self.answers(as_user(outsider), project, held) == [404] * 8
        # Another reviewer of the same project: their own queue, never Rita's assignment.
        assert self.answers(as_user(ravi), project, held) == [200, 200, 200] + [404] * 5

    def test_two_reviewers_claiming_in_turn_share_the_item_that_needs_two_reviews(
        self, as_user: ClientFactory, rita: User, ravi: User, project: Project
    ) -> None:
        # The spec's integration check says two reviewers "receive different items". That holds
        # for claims that overlap (SKIP LOCKED); in turn, the best open item is handed to both
        # until its `reviews_per_item` slots are taken. Pinned so nobody reads more into it.
        first = claimed(as_user(rita), project)
        second = claimed(as_user(ravi), project)

        assert first["item"]["id"] == second["item"]["id"]
        assert first["id"] != second["id"]


@pytest.mark.usefixtures("items")
class TestBlindReview:
    def test_no_answer_a_reviewer_can_get_contains_the_model_label(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        seen: list[str] = []

        def call(method: str, url: str, **kwargs: Any) -> Any:
            response = getattr(client, method)(url, **kwargs)
            seen.append(response.text)
            return response

        base = f"{API}/projects/{project.id}"
        first = call("post", f"{base}/assignments/claim").json()
        call("put", assignment_url(first["id"], "draft"), json=web_app_draft(first))
        call("put", assignment_url(first["id"], "draft"), json={"scores": {"1": {"value": 99}}})
        call("post", assignment_url(first["id"], "heartbeat"))
        call("post", assignment_url(first["id"], "submit"), json={"scores": {}})
        call("post", assignment_url(first["id"], "submit"), json={"scores": scores_for(first)})
        second = call("post", f"{base}/assignments/claim").json()
        call("post", assignment_url(second["id"], "release"))
        third = call("post", f"{base}/assignments/claim").json()
        clock.advance(minutes=project.lease_minutes, seconds=1)
        call("post", assignment_url(third["id"], "heartbeat"))
        for assignment in (first, second, third):
            call("get", assignment_url(assignment["id"]))
        for path in ("", "/queue/summary", "/assignments/mine", "/criteria", "/members"):
            call("get", base + path)
        call("get", f"{base}/items")
        call("get", f"{base}/items/{first['item']['id']}")
        call("get", f"{API}/projects")
        call("get", f"{API}/auth/me")

        assert len(seen) == 22
        assert not [text for text in seen if SECRET_LABEL in text]
        assert first["item"]["model_label"] is None

    def test_an_open_project_shows_the_label_to_its_reviewers(
        self,
        db: Session,
        as_user: ClientFactory,
        rita: User,
        owner: User,
        make_project: ProjectFactory,
    ) -> None:
        open_project = make_project(
            owner, status="active", reviewers=(rita,), blind_model_labels=False
        )
        add_rubric(db, open_project)
        add_items(db, open_project, owner, 1, model_label=SECRET_LABEL)

        assert claimed(as_user(rita), open_project)["item"]["model_label"] == SECRET_LABEL


BAD_VALUES: list[Any] = [
    "3",
    3.0,
    3.5,
    True,
    [3],
    {"v": 3},
    -1,
    0,
    6,
    2**15,
    2**63,
    10**40,
    -(10**40),
]


@pytest.mark.usefixtures("items")
class TestHostileScores:
    @pytest.mark.parametrize("value", BAD_VALUES, ids=repr)
    @pytest.mark.parametrize("action", ["draft", "submit"])
    def test_a_value_that_is_not_a_whole_number_on_the_scale_is_422_on_its_field(
        self, as_user: ClientFactory, rita: User, project: Project, action: str, value: Any
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        scores = scores_for(held)
        target = str(held["criteria"][0]["id"])
        scores[target]["value"] = value
        method = client.put if action == "draft" else client.post

        response = method(assignment_url(held["id"], action), json={"scores": scores})

        assert (response.status_code, error_code(response)) == (422, "validation_failed")
        fields = [detail["field"] for detail in response.json()["error"]["details"]]
        assert fields and all(field.startswith(f"scores.{target}.value") for field in fields)
        assert client.get(assignment_url(held["id"])).json()["status"] == "claimed"

    @pytest.mark.parametrize(
        "body",
        [
            {"scores": []},
            {"scores": None},
            {"scores": {"1": None}},
            {"scores": {"1": 3}},
            {"scores": {"1": {"value": 1, "rationale": 5}}},
            {"scores": {"1": {"value": 1, "rationale": "a\x00b"}}},
            {"scores": {"1\x00": {"value": 1, "rationale": ""}}},
            {"scores": {"1": {"value": 1, "rationale": "x" * 2001}}},
            {"scores": {}, "comment": "a\x00"},
            {"scores": {}, "comment": 7},
            {"scores": {}, "comments": ""},
            {"scores": {str(n): {"value": 1, "rationale": ""} for n in range(51)}},
        ],
        ids=lambda body: repr(body)[:40],
    )
    @pytest.mark.parametrize("action", ["draft", "submit"])
    def test_a_malformed_body_is_422_and_never_a_server_error(
        self,
        as_user: ClientFactory,
        rita: User,
        project: Project,
        action: str,
        body: dict[str, Any],
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        method = client.put if action == "draft" else client.post

        response = method(assignment_url(held["id"], action), json=body)

        assert (response.status_code, error_code(response)) == (422, "validation_failed")

    def test_long_unicode_text_is_stored_as_sent(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        scores = scores_for(held)
        rationale = ("é😀\u202e日本語" * 400)[:2000]
        for score in scores.values():
            score["rationale"] = rationale
        comment = "😀" * 4000

        response = client.post(
            assignment_url(held["id"], "submit"), json={"scores": scores, "comment": comment}
        )

        assert response.status_code == 200
        assert response.json()["draft"] == {"scores": scores, "comment": comment}


@pytest.mark.usefixtures("items")
class TestDefects:
    @pytest.mark.xfail(
        strict=True,
        reason="M2-D1: a draft saved before the lease ran out is not on the assignment the "
        "reviewer gets when they claim the same item again, and the web app has dropped its own "
        "copy by then (it only keeps unsaved edits). Fix here, or in the web app and delete this.",
    )
    def test_claiming_the_same_item_again_after_the_lease_ran_out_brings_the_draft_back(
        self, as_user: ClientFactory, rita: User, project: Project, clock: FakeClock
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        draft = web_app_draft(held, accuracy=4)
        client.put(assignment_url(held["id"], "draft"), json=draft)
        clock.advance(minutes=project.lease_minutes, seconds=1)

        again = claimed(client, project)

        assert again["item"]["id"] == held["item"]["id"]
        assert again["id"] != held["id"]
        assert again["draft"] == draft

    @pytest.mark.xfail(
        strict=True,
        reason="M2-D2: a released (skipped) item is the next one the same reviewer is handed, "
        "so Skip cannot get a reviewer past an item (spec decision, both builders raised it).",
    )
    def test_a_skipped_item_is_not_the_next_one_handed_to_the_same_reviewer(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        skipped = claimed(client, project)
        client.post(assignment_url(skipped["id"], "release"))

        following = claimed(client, project)

        assert following["item"]["id"] != skipped["item"]["id"]

    def test_the_rationale_limit_applies_to_the_trimmed_text(
        self, as_user: ClientFactory, rita: User, project: Project
    ) -> None:
        client = as_user(rita)
        held = claimed(client, project)
        scores = scores_for(held)
        for score in scores.values():
            score["rationale"] = "  " + "x" * 2000 + "\n"

        response = client.post(
            assignment_url(held["id"], "submit"),
            json={"scores": scores, "comment": "  " + "c" * 4000 + " \n"},
        )

        assert response.status_code == 200
        body = response.json()
        assert body["draft"]["comment"] == "c" * 4000
        assert {score["rationale"] for score in body["draft"]["scores"].values()} == {"x" * 2000}
