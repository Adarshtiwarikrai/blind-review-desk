"""The demo seed: exact contents, determinism, and that the API accepts what it created."""

import hashlib
import json
from collections import Counter

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import seed
from app.models import AuditEvent, Criterion, Item, Project, ProjectMember, User
from tests.conftest import UserFactory


@pytest.fixture
def seed_cli(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    """Run ``seed.main`` against the test transaction instead of a session of its own."""
    monkeypatch.setattr(seed, "get_sessionmaker", lambda: lambda: db)


def fingerprint(db: Session) -> str:
    rows = db.execute(
        select(Item.id, Item.external_id, Item.prompt, Item.response, Item.priority).order_by(
            Item.id
        )
    ).all()
    return hashlib.sha256(json.dumps([list(row) for row in rows]).encode()).hexdigest()


@pytest.mark.usefixtures("seed_cli")
class TestSeed:
    def test_creates_the_documented_accounts_projects_rubric_and_items(self, db: Session) -> None:
        assert seed.main(["--reset"]) == 0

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
        assert statuses == {("open", 2)}
        actions = Counter(db.execute(select(AuditEvent.action)).scalars())
        assert actions["project.published"] == 1
        assert actions["import.created"] == 1

    def test_two_runs_produce_identical_rows(self, db: Session) -> None:
        seed.main(["--reset"])
        first = fingerprint(db)
        seed.main(["--reset"])

        assert fingerprint(db) == first
        assert db.execute(select(func.min(User.id))).scalar_one() == 1

    def test_if_empty_seeds_once_and_then_leaves_the_data_alone(self, db: Session) -> None:
        seed.wipe(db)

        assert seed.main(["--if-empty"]) == 0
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

        assert seed.main([]) == 0
        assert db.execute(select(func.count()).select_from(Item)).scalar_one() == 600

    def test_a_seeded_owner_signs_in_and_walks_all_600_items_by_cursor(
        self, db: Session, api: TestClient
    ) -> None:
        seed.main(["--reset"])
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
        seed.main(["--reset"])
        api.post(
            "/api/v1/auth/login", json={"email": "rita@kappa.test", "password": "kappa-desk-demo"}
        )
        project_id = api.get("/api/v1/projects", params={"status": "active"}).json()["items"][0][
            "id"
        ]

        response = api.put(f"/api/v1/projects/{project_id}/criteria", json={"criteria": []})

        assert response.status_code == 403
