"""The demo seed: exact contents, determinism, and that the API accepts what it created."""

import hashlib
import json
import statistics
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from itertools import pairwise

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import seed
from app.models import (
    Assignment,
    AuditEvent,
    Criterion,
    FinalScore,
    Item,
    Project,
    ProjectMember,
    Score,
    User,
)
from tests.conftest import UserFactory

# Most tests here are about accounts, projects and items; they skip the simulated reviews.
NO_REVIEWS = ["--reviews", "0"]


@pytest.fixture
def seed_cli(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    """Run ``seed.main`` against the test transaction instead of a session of its own."""
    monkeypatch.setattr(seed, "get_sessionmaker", lambda: lambda: db)


def fingerprint(db: Session) -> str:
    """Everything the seed decides, except the timestamps (they follow the day it runs)."""
    items = db.execute(
        select(
            Item.id,
            Item.external_id,
            Item.prompt,
            Item.response,
            Item.priority,
            Item.status,
            Item.disagreement,
        ).order_by(Item.id)
    ).all()
    scores = db.execute(
        select(
            Score.item_id, Score.reviewer_id, Score.criterion_id, Score.value, Score.rationale
        ).order_by(Score.item_id, Score.reviewer_id, Score.criterion_id)
    ).all()
    rows = [[str(value) for value in row] for row in [*items, *scores]]
    return hashlib.sha256(json.dumps(rows).encode()).hexdigest()


@pytest.mark.usefixtures("seed_cli")
class TestSeed:
    def test_creates_the_documented_accounts_projects_rubric_and_items(self, db: Session) -> None:
        assert seed.main(["--reset", *NO_REVIEWS]) == 0

        users = db.execute(select(User).order_by(User.id)).scalars().all()
        assert len(users) == 10
        assert [user.email for user in users if user.is_admin] == ["admin@kappa.test"]

        draft, active = db.execute(select(Project).order_by(Project.id)).scalars().all()
        assert (draft.name, draft.status) == ("Support reply tone", "draft")
        assert (active.name, active.status) == ("Summarisation quality", "active")
        roles = Counter(
            db.execute(
                select(ProjectMember.role).where(ProjectMember.project_id == active.id)
            ).scalars()
        )
        assert roles == {"owner": 2, "reviewer": 6, "adjudicator": 1}

        rubric = (
            db.execute(
                select(Criterion)
                .where(Criterion.project_id == active.id)
                .order_by(Criterion.position)
            )
            .scalars()
            .all()
        )
        assert [(c.key, c.kind, c.scale_min, c.scale_max) for c in rubric] == [
            ("accuracy", "ordinal", 1, 5),
            ("coverage", "ordinal", 1, 5),
            ("fluency", "ordinal", 1, 5),
            ("verdict", "nominal", 0, 2),
        ]
        assert len(rubric[3].labels) == 3

        per_model = dict(
            db.execute(
                select(Item.model_label, func.count())
                .where(Item.project_id == active.id)
                .group_by(Item.model_label)
            ).all()
        )
        assert per_model == {"atlas-2": 200, "birch-large": 200, "cedar-mini": 200}
        assert db.execute(select(func.count()).select_from(Item)).scalar_one() == 600
        statuses = set(db.execute(select(Item.status, Item.reviews_needed)).all())
        assert statuses == {("open", 3)}
        actions = Counter(db.execute(select(AuditEvent.action)).scalars())
        assert actions["project.published"] == 1
        assert actions["import.created"] == 1

    def test_two_runs_produce_identical_rows(self, db: Session) -> None:
        seed.main(["--reset", "--reviews", "300"])
        first = fingerprint(db)
        seed.main(["--reset", "--reviews", "300"])

        assert fingerprint(db) == first
        assert db.execute(select(func.min(User.id))).scalar_one() == 1
        assert db.execute(select(func.count()).select_from(Score)).scalar_one() == 300 * 4

    def test_item_ids_do_not_give_the_model_away(self, db: Session) -> None:
        """Reviewers see the external id, and the seeded project hides model labels."""
        seed.main(["--reset", *NO_REVIEWS])

        items = db.execute(select(Item.external_id, Item.model_label).order_by(Item.id)).all()
        assert sorted(external_id for external_id, _ in items) == [
            f"summary-{number:04d}" for number in range(1, 601)
        ]
        assert not [
            external_id
            for external_id, model_label in items
            if model_label in external_id or "article" in external_id
        ]
        # Nor does the number: every model's ids are spread over the whole range.
        numbers = defaultdict(list)
        for external_id, model_label in items:
            numbers[model_label].append(int(external_id.removeprefix("summary-")))
        for of_model in numbers.values():
            assert min(of_model) < 30
            assert max(of_model) > 570
            assert 250 < statistics.fmean(of_model) < 350

    def test_the_order_of_the_items_does_not_give_the_model_away_either(self, db: Session) -> None:
        """QA defect M2-D9. A reviewer sees ``item.id`` too, and the queue hands items out by
        priority and id: neither the id nor the order in which items come up may follow the
        models. (Written model by model, ``id % 3`` was the model.)"""
        seed.main(["--reset", *NO_REVIEWS])

        rows = db.execute(select(Item.id, Item.model_label, Item.priority)).all()
        labels = sorted({label for _, label, _ in rows})
        assert len(labels) == 3

        # No residue class of the id belongs to one model.
        for modulus in (2, 3, 4, 5, 6):
            for residue in range(modulus):
                counts = Counter(label for id_, label, _ in rows if id_ % modulus == residue)
                assert len(counts) == 3, (modulus, residue)
                assert max(counts.values()) < 0.5 * sum(counts.values()), (modulus, residue)

        # In the order the queue serves them, the next item's model cannot be told from the
        # last one's: every model follows every model, itself included, about equally often.
        queue = [label for _, label, _ in sorted(rows, key=lambda row: (-row[2], row[0]))]
        follows = Counter(pairwise(queue))
        assert len(follows) == 9
        assert max(follows.values()) < 2 * min(follows.values()), follows
        # And each model's items are spread over the whole range of ids.
        lowest = min(id_ for id_, _, _ in rows)
        for label in labels:
            places = [id_ - lowest for id_, of, _ in rows if of == label]
            assert 250 < statistics.fmean(places) < 350

    def test_a_negative_number_of_reviews_is_refused(self) -> None:
        with pytest.raises(SystemExit):
            seed.main(["--reset", "--reviews", "-1"])

    def test_more_reviews_than_the_items_can_take_stops_when_the_queue_is_empty(
        self, db: Session
    ) -> None:
        seed.wipe(db)
        reviewers = [seed._user(db, account) for account in seed.REVIEWERS]
        owner = seed._user(db, seed.OWNERS[0])
        project = seed.projects_service.create_project(
            db, data=seed.ACTIVE_PROJECT, user_id=owner.id
        ).project
        seed._add_members(db, project, owner, "reviewer", reviewers)
        seed.criteria_service.replace_criteria(
            db,
            project_id=project.id,
            criteria=[seed.CriterionIn.model_validate(criterion) for criterion in seed.RUBRIC],
        )
        seed.projects_service.publish_project(
            db, project_id=project.id, actor_id=owner.id, my_role="owner"
        )
        four_items = b"\n".join(seed.build_items().split(b"\n")[:4])
        seed.imports_service.import_items(
            db,
            project_id=project.id,
            uploader_id=owner.id,
            filename="four.jsonl",
            data=four_items,
            mode="strict",
        )

        done = seed.simulate_reviews(
            db, project=project, reviewers=reviewers, reviews=500, now=datetime.now(UTC)
        )

        assert done == 4 * 3

    def test_if_empty_seeds_once_and_then_leaves_the_data_alone(self, db: Session) -> None:
        seed.wipe(db)

        assert seed.main(["--if-empty", *NO_REVIEWS]) == 0
        db.execute(
            select(User).where(User.email == "admin@kappa.test")
        ).scalar_one().display_name = "Renamed"
        db.commit()
        assert seed.main(["--if-empty"]) == 0

        assert db.execute(select(func.count()).select_from(User)).scalar_one() == 10
        names = db.execute(select(User.display_name).where(User.is_admin)).scalars().all()
        assert names == ["Renamed"]

    def test_without_a_flag_it_refuses_a_database_that_has_users(
        self, db: Session, make_user: UserFactory
    ) -> None:
        seed.wipe(db)
        make_user()

        assert seed.main([]) == 1
        assert db.execute(select(func.count()).select_from(User)).scalar_one() == 1

    def test_without_a_flag_it_seeds_an_empty_database(self, db: Session) -> None:
        seed.wipe(db)

        assert seed.main(NO_REVIEWS) == 0
        assert db.execute(select(func.count()).select_from(Item)).scalar_one() == 600

    def test_a_seeded_owner_signs_in_and_walks_all_600_items_by_cursor(
        self, db: Session, api: TestClient
    ) -> None:
        seed.main(["--reset", *NO_REVIEWS])
        login = api.post(
            "/api/v1/auth/login",
            json={"email": "olivia@kappa.test", "password": "kappa-desk-demo"},
        )
        assert login.status_code == 200
        active = api.get("/api/v1/projects", params={"status": "active"}).json()["items"][0]
        assert active["item_counts"] == {"open": 600, "needs_adjudication": 0, "resolved": 0}

        seen: list[int] = []
        cursor: str | None = None
        while True:
            params: dict[str, str | int] = {"limit": 50}
            if cursor:
                params["cursor"] = cursor
            page = api.get(f"/api/v1/projects/{active['id']}/items", params=params).json()
            seen += [item["id"] for item in page["items"]]
            cursor = page["next_cursor"]
            if cursor is None:
                break

        assert len(seen) == len(set(seen)) == 600

    def test_a_seeded_reviewer_cannot_change_the_frozen_rubric(
        self, db: Session, api: TestClient
    ) -> None:
        seed.main(["--reset", *NO_REVIEWS])
        api.post(
            "/api/v1/auth/login", json={"email": "rita@kappa.test", "password": "kappa-desk-demo"}
        )
        project_id = api.get("/api/v1/projects", params={"status": "active"}).json()["items"][0][
            "id"
        ]

        response = api.put(f"/api/v1/projects/{project_id}/criteria", json={"criteria": []})

        assert response.status_code == 403


@pytest.mark.usefixtures("seed_cli")
class TestSimulatedReviews:
    """The 1500 reviews of Milestone 2, made through the claim and submit services."""

    @pytest.fixture
    def seeded(self, db: Session) -> Project:
        assert seed.main(["--reset"]) == 0
        return db.execute(select(Project).where(Project.status == "active")).scalar_one()

    def test_1500_reviews_finish_500_items_and_leave_100_untouched(
        self, db: Session, seeded: Project
    ) -> None:
        assignments = db.execute(select(Assignment.status, Assignment.reviewer_id)).all()
        assert Counter(status for status, _ in assignments) == {"submitted": 1500}
        # Round-robin: every reviewer did the same share.
        assert set(Counter(reviewer for _, reviewer in assignments).values()) == {250}

        items = db.execute(select(Item)).scalars().all()
        by_status = Counter(item.status for item in items)
        assert by_status["open"] == 100
        assert by_status["resolved"] + by_status["needs_adjudication"] == 500
        # Both outcomes are well represented: the demo has work for the adjudicator and
        # consensus scores for the analytics.
        assert by_status["resolved"] >= 150
        assert by_status["needs_adjudication"] >= 150
        assert {(item.slots_taken, item.submitted_count) for item in items} == {(0, 0), (3, 3)}
        # The 20 high-priority articles (60 items) went first.
        assert {item.status for item in items if item.priority == 10} <= {
            "resolved",
            "needs_adjudication",
        }

        assert db.execute(select(func.count()).select_from(Score)).scalar_one() == 1500 * 4
        finals = db.execute(select(FinalScore.source, func.count()).group_by(FinalScore.source))
        assert dict(finals.all()) == {"consensus": by_status["resolved"] * 4}
        assert seeded.stats_version == 1500

    def test_the_reviews_are_spread_over_the_last_14_days(
        self, db: Session, seeded: Project
    ) -> None:
        first, last = db.execute(
            select(func.min(Assignment.claimed_at), func.max(Assignment.submitted_at))
        ).one()
        now = datetime.now(UTC)

        assert now - timedelta(days=14, minutes=5) < first < now - timedelta(days=13, hours=23)
        assert now - timedelta(hours=1) < last <= now
        days = db.execute(select(func.date_trunc("day", Assignment.submitted_at)).distinct()).all()
        assert len(days) >= 14
        durations = db.execute(select(Assignment.duration_seconds)).scalars().all()
        assert 45 <= min(durations) <= max(durations) <= 240

    def test_one_reviewer_is_clearly_noisier_and_two_are_biased(
        self, db: Session, seeded: Project
    ) -> None:
        """What the agreement analytics of Milestone 3 are meant to find is really in the data."""
        ordinal = db.execute(
            select(Criterion.id).where(
                Criterion.project_id == seeded.id, Criterion.kind == "ordinal"
            )
        ).scalars()
        rows = db.execute(
            select(Score.item_id, Score.criterion_id, Score.value, User.email)
            .join(User, User.id == Score.reviewer_id)
            .where(Score.criterion_id.in_(list(ordinal)))
        ).all()
        by_cell: dict[tuple[int, int], list[tuple[str, int]]] = defaultdict(list)
        for item_id, criterion_id, value, email in rows:
            by_cell[(item_id, criterion_id)].append((email, value))
        # How far each reviewer is from the other two reviewers of the same item, on average.
        distance: dict[str, list[float]] = defaultdict(list)
        signed: dict[str, list[float]] = defaultdict(list)
        for ratings in by_cell.values():
            for email, value in ratings:
                others = statistics.fmean(v for other, v in ratings if other != email)
                distance[email].append(abs(value - others))
                signed[email].append(value - others)
        spread = {email: statistics.fmean(values) for email, values in distance.items()}
        lean = {email: statistics.fmean(values) for email, values in signed.items()}

        noisy = seed.REVIEWERS[-1][0]
        assert max(spread, key=lambda email: spread[email]) == noisy
        assert spread[noisy] > 1.4 * max(v for email, v in spread.items() if email != noisy)
        lenient, strict = seed.REVIEWERS[1][0], seed.REVIEWERS[2][0]
        assert max(lean, key=lambda email: lean[email]) == lenient
        assert min(lean, key=lambda email: lean[email]) == strict
        assert lean[lenient] > 0.25
        assert lean[strict] < -0.25

    def test_the_models_differ_and_the_verdict_is_contested(
        self, db: Session, seeded: Project
    ) -> None:
        accuracy, verdict = (
            db.execute(
                select(Criterion.id).where(Criterion.project_id == seeded.id, Criterion.key == key)
            ).scalar_one()
            for key in ("accuracy", "verdict")
        )
        means = dict(
            db.execute(
                select(Item.model_label, func.avg(Score.value))
                .join(Item, Item.id == Score.item_id)
                .where(Score.criterion_id == accuracy)
                .group_by(Item.model_label)
            ).all()
        )
        assert float(means["atlas-2"]) > float(means["birch-large"]) + 0.15
        assert float(means["birch-large"]) > float(means["cedar-mini"]) + 0.15

        verdicts: dict[int, list[int]] = defaultdict(list)
        for item_id, value in db.execute(
            select(Score.item_id, Score.value).where(Score.criterion_id == verdict)
        ):
            verdicts[item_id].append(value)
        assert {value for values in verdicts.values() for value in values} == {0, 1, 2}
        unanimous = sum(len(set(values)) == 1 for values in verdicts.values())
        three_way = sum(len(set(values)) == 3 for values in verdicts.values())
        # Ambiguous, not random: reviewers often agree, often do not, and sometimes split
        # three ways (no majority, so the item goes to adjudication whatever the threshold).
        assert 0.25 < unanimous / len(verdicts) < 0.75
        assert three_way >= 5
        rationales = db.execute(
            select(func.count())
            .select_from(Score)
            .where(Score.criterion_id == verdict, Score.rationale == "")
        ).scalar_one()
        assert rationales == 0

    def test_a_seeded_reviewer_finds_their_history_and_the_rest_of_the_queue(
        self, db: Session, seeded: Project, api: TestClient
    ) -> None:
        api.post(
            "/api/v1/auth/login", json={"email": "rita@kappa.test", "password": "kappa-desk-demo"}
        )

        summary = api.get(f"/api/v1/projects/{seeded.id}/queue/summary").json()
        assert summary == {
            "available_to_me": 100,
            "skipped_by_me": 0,
            "submitted_by_me": 250,
            "active_assignment_id": None,
        }
        mine = api.get(f"/api/v1/projects/{seeded.id}/assignments/mine", params={"limit": 100})
        assert len(mine.json()["items"]) == 100
        assert mine.json()["next_cursor"] is not None

        claimed = api.post(
            f"/api/v1/projects/{seeded.id}/assignments/claim",
            headers={"X-Requested-With": "kappa-desk"},
        )
        assert claimed.status_code == 200
        assert claimed.json()["item"]["model_label"] is None
        assert claimed.json()["item"]["external_id"].startswith("summary-")
