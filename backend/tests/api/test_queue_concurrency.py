"""The queue under real contention: real threads, real PostgreSQL, committed transactions.

The other test modules run inside one rolled-back transaction on one connection, which cannot
show a race. Here every request gets its own pooled connection and commits, exactly as in
production, and each test deletes what it created.

The assertions are about outcomes that must hold however the threads interleave; nothing here
depends on timing. Where two requests need different ideas of "now" (a lease that has passed for
one caller but not for the other) the clock is injected per request through a header.
"""

import threading
import time
from collections import Counter
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from functools import partial
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, delete, event, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings, now
from app.db import get_db
from app.deps import SESSION_COOKIE
from app.main import create_app
from app.models import (
    Assignment,
    Criterion,
    FinalScore,
    ImportBatch,
    Item,
    Project,
    ProjectMember,
    Score,
    User,
)
from app.services import auth as auth_service
from app.services import disagreement
from app.services.disagreement import CriterionRatings
from tests.api.reviewing import API, assignment_url, scores_for
from tests.conftest import CSRF

CLOCK_HEADER = "X-Test-Now"
# Generous on purpose: a busy machine may be slow, and a deadlock would hang forever.
PATIENCE_SECONDS = 300


@dataclass
class Live:
    """A committed world and an application that serves it from a connection pool."""

    app: FastAPI
    engine: Engine
    sessions: sessionmaker[Session]
    created_projects: list[int] = field(default_factory=list)
    created_users: list[int] = field(default_factory=list)
    clients: list[TestClient] = field(default_factory=list)
    _numbers: Iterator[int] = field(default_factory=lambda: iter(range(1, 10**6)))

    def user(self, db: Session) -> tuple[User, str]:
        """A user and the token of a session signed in as them."""
        number = next(self._numbers)
        stamp = time.monotonic_ns()
        user = User(
            email=f"concurrent-{stamp}-{number}@example.test",
            display_name=f"Reviewer {number}",
            password_hash="not-a-hash: these users never log in with a password",
        )
        db.add(user)
        db.flush()
        self.created_users.append(user.id)
        token = auth_service.start_session(db, user=user, now=datetime.now(UTC)).token
        return user, token

    def project(
        self, db: Session, *, reviewers: list[User], items: int, **settings: Any
    ) -> Project:
        """An active project with a three-criterion rubric and ``items`` open items."""
        owner, _ = self.user(db)
        project = Project(
            name=f"Concurrency {time.monotonic_ns()}-{next(self._numbers)}",
            status="active",
            created_by=owner.id,
            **settings,
        )
        db.add(project)
        db.flush()
        self.created_projects.append(project.id)
        db.add(ProjectMember(project_id=project.id, user_id=owner.id, role="owner"))
        db.add_all(
            ProjectMember(project_id=project.id, user_id=user.id, role="reviewer")
            for user in reviewers
        )
        db.add_all(
            [
                Criterion(
                    project_id=project.id,
                    position=1,
                    key="accuracy",
                    title="Accuracy",
                    kind="ordinal",
                    scale_min=1,
                    scale_max=5,
                    labels=[],
                ),
                Criterion(
                    project_id=project.id,
                    position=2,
                    key="fluency",
                    title="Fluency",
                    kind="ordinal",
                    scale_min=1,
                    scale_max=5,
                    labels=[],
                    weight=2,
                ),
                Criterion(
                    project_id=project.id,
                    position=3,
                    key="verdict",
                    title="Verdict",
                    kind="nominal",
                    scale_min=0,
                    scale_max=2,
                    labels=[
                        {"value": 0, "label": "Publish"},
                        {"value": 1, "label": "Edit"},
                        {"value": 2, "label": "Reject"},
                    ],
                    rationale_required=True,
                ),
            ]
        )
        batch = ImportBatch(
            project_id=project.id,
            uploaded_by=owner.id,
            filename="concurrency.jsonl",
            total_lines=items,
            accepted=items,
            rejected=0,
        )
        db.add(batch)
        db.flush()
        db.add_all(
            Item(
                project_id=project.id,
                batch_id=batch.id,
                external_id=f"item-{index:04d}",
                prompt="Summarise the article.",
                response="A summary.",
                model_label="model-a",
                reviews_needed=project.reviews_per_item,
            )
            for index in range(items)
        )
        db.commit()
        return project

    def client(self, token: str, *, at: datetime | None = None) -> TestClient:
        """A signed-in client; ``at`` fixes the time every request of this client happens at.

        Not entered as a context manager: that would run the application's startup once per
        client, from many threads at once. The fixture closes every client at the end.
        """
        headers = CSRF | ({CLOCK_HEADER: at.isoformat()} if at else {})
        client = TestClient(self.app, raise_server_exceptions=False, headers=headers)
        client.cookies.set(SESSION_COOKIE, token)
        self.clients.append(client)
        return client


def _clock(request: Request) -> datetime:
    stated = request.headers.get(CLOCK_HEADER)
    return datetime.fromisoformat(stated) if stated else datetime.now(UTC)


@pytest.fixture
def live(engine: Engine) -> Iterator[Live]:
    # ``engine`` only guarantees that the schema is migrated; requests use a pool of their own,
    # large enough that no thread waits for a connection.
    pool = create_engine(get_settings().test_database_url, pool_size=40, max_overflow=0)
    sessions = sessionmaker(bind=pool, expire_on_commit=False)

    def session_per_request() -> Iterator[Session]:
        session = sessions()
        try:
            yield session
        finally:
            session.close()

    app = create_app()
    app.dependency_overrides[get_db] = session_per_request
    app.dependency_overrides[now] = _clock
    world = Live(app=app, engine=pool, sessions=sessions)
    # Build the middleware stack once, before threads race to do it.
    assert world.client("no-session").get(f"{API}/healthz").status_code == 200
    try:
        yield world
    finally:
        for client in world.clients:
            client.close()
        with sessions() as db:
            # Deleting a project takes its items, assignments, scores and members with it.
            db.execute(delete(Project).where(Project.id.in_(world.created_projects)))
            db.execute(delete(User).where(User.id.in_(world.created_users)))
            db.commit()
        pool.dispose()


def run_together[T](jobs: list[Callable[[], T]]) -> list[T]:
    """Run the jobs on one thread each, released at the same instant; their results in order."""
    barrier = threading.Barrier(len(jobs))

    def released(job: Callable[[], T]) -> T:
        barrier.wait(timeout=PATIENCE_SECONDS)
        return job()

    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = [pool.submit(released, job) for job in jobs]
        return [future.result(timeout=PATIENCE_SECONDS) for future in futures]


def claim_url(project: Project) -> str:
    return f"{API}/projects/{project.id}/assignments/claim"


def live_claims(db: Session, item_id: int) -> list[tuple[int, str]]:
    return [
        (row.reviewer_id, row.status)
        for row in db.execute(
            select(Assignment)
            .where(Assignment.item_id == item_id, Assignment.status.in_(["claimed", "submitted"]))
            .order_by(Assignment.id)
        ).scalars()
    ]


def test_twenty_reviewers_review_fifty_items_twice_without_a_single_collision(
    live: Live,
) -> None:
    """Milestone 2 acceptance 1: 20 reviewers claim and submit in a loop over 50 items with
    reviews_per_item=2 until every one of them gets 204."""
    reviewers, items, per_item = 20, 50, 2
    with live.sessions() as db:
        users = [live.user(db) for _ in range(reviewers)]
        project = live.project(
            db, reviewers=[user for user, _ in users], items=items, reviews_per_item=per_item
        )

    def work(index: int, token: str) -> list[int]:
        """One reviewer's loop; every status code it saw."""
        seen: list[int] = []
        client = live.client(token)
        while True:
            claimed = client.post(claim_url(project))
            seen.append(claimed.status_code)
            if claimed.status_code != 200:
                return seen
            assignment = claimed.json()
            # Reviewers differ, so some items resolve and some go to adjudication.
            scores = scores_for(assignment, accuracy=1 + index % 5, fluency=3, verdict=index % 2)
            submitted = client.post(
                assignment_url(assignment["id"], "submit"), json={"scores": scores}
            )
            seen.append(submitted.status_code)
            if submitted.status_code != 200:
                return seen

    outcomes = run_together([partial(work, index, token) for index, (_, token) in enumerate(users)])

    statuses = Counter(status for seen in outcomes for status in seen)
    assert not [status for status in statuses if status >= 500], statuses
    # Every request succeeded, and every reviewer stopped on a 204.
    assert set(statuses) == {200, 204}, statuses
    assert [seen[-1] for seen in outcomes] == [204] * reviewers
    assert statuses[200] == 2 * items * per_item

    with live.sessions() as db:
        assignments = db.execute(
            select(Assignment.item_id, Assignment.reviewer_id, Assignment.status).where(
                Assignment.project_id == project.id
            )
        ).all()
        # Exactly 100 assignments, all submitted: no claim was abandoned, lost or repeated.
        assert len(assignments) == items * per_item
        assert {status for _, _, status in assignments} == {"submitted"}
        pairs = [(item_id, reviewer_id) for item_id, reviewer_id, _ in assignments]
        assert len(set(pairs)) == len(pairs)
        per_item_counts = Counter(item_id for item_id, _ in pairs)
        assert len(per_item_counts) == items
        assert set(per_item_counts.values()) == {per_item}

        rows = db.execute(select(Item).where(Item.project_id == project.id)).scalars().all()
        assert {(item.slots_taken, item.submitted_count) for item in rows} == {(per_item, per_item)}
        assert {item.status for item in rows} <= {"resolved", "needs_adjudication"}

        # No lost update in the routing either: each item's stored disagreement is what its
        # two stored reviews give, and only resolved items have final scores.
        criteria = (
            db.execute(select(Criterion).where(Criterion.project_id == project.id)).scalars().all()
        )
        finals = Counter(
            db.execute(
                select(FinalScore.item_id)
                .join(Item, Item.id == FinalScore.item_id)
                .where(Item.project_id == project.id)
            ).scalars()
        )
        for item in rows:
            values: dict[int, list[int]] = {criterion.id: [] for criterion in criteria}
            for criterion_id, value in db.execute(
                select(Score.criterion_id, Score.value).where(Score.item_id == item.id)
            ):
                values[criterion_id].append(value)
            assert {len(given) for given in values.values()} == {per_item}
            expected = disagreement.evaluate(
                [
                    CriterionRatings(
                        criterion.id,
                        criterion.kind,
                        criterion.scale_min,
                        criterion.scale_max,
                        criterion.weight,
                        values[criterion.id],
                    )
                    for criterion in criteria
                ],
                threshold=Decimal("0.250"),
            )
            assert (item.status, item.disagreement) == (expected.status, expected.disagreement)
            assert finals[item.id] == (len(criteria) if item.status == "resolved" else 0)

        # One bump per submit: the counter is incremented in the database, not read and written.
        version = db.execute(
            select(Project.stats_version).where(Project.id == project.id)
        ).scalar_one()
        assert version == items * per_item


def test_a_claim_waits_for_a_locked_candidate_instead_of_answering_204(live: Live) -> None:
    """SKIP LOCKED alone would tell the second reviewer "nothing to claim" while the only item
    is locked by a claimer that leaves a slot free. The claim has to wait for it."""
    with live.sessions() as db:
        (first, _), (second, token) = live.user(db), live.user(db)
        project = live.project(db, reviewers=[first, second], items=1, reviews_per_item=2)
        item_id = db.execute(select(Item.id).where(Item.project_id == project.id)).scalar_one()

    client = live.client(token)
    with live.sessions() as other_claimer:
        # Another claimer is in the middle of its transaction: it holds the item's row lock.
        other_claimer.execute(select(Item).where(Item.id == item_id).with_for_update())

        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(client.post, claim_url(project))
            # Wait until the claim is really blocked on that lock (not just slow to start).
            deadline = time.monotonic() + PATIENCE_SECONDS
            with live.sessions() as observer:
                while not observer.execute(
                    text(
                        "SELECT count(*) FROM pg_stat_activity"
                        " WHERE wait_event_type = 'Lock' AND query LIKE '%picked%'"
                        " AND pid <> pg_backend_pid()"
                    )
                ).scalar_one():
                    assert time.monotonic() < deadline, "the claim never waited for the lock"
                    assert not pending.done(), "the claim answered without waiting"
                    observer.rollback()
                    time.sleep(0.02)
            assert not pending.done()

            # The other claimer finishes, taking one of the two slots.
            other_claimer.execute(
                text("UPDATE items SET slots_taken = 1 WHERE id = :id"), {"id": item_id}
            )
            other_claimer.commit()
            response = pending.result(timeout=PATIENCE_SECONDS)

    assert response.status_code == 200
    assert response.json()["item"]["id"] == item_id
    with live.sessions() as db:
        assert db.execute(select(Item.slots_taken).where(Item.id == item_id)).scalar_one() == 2


def test_one_reviewer_claiming_from_many_tabs_at_once_gets_one_assignment(live: Live) -> None:
    """The same reviewer, eight simultaneous claims: the partial unique index stops the second
    insert, the retry finds the first, and everyone is answered with the same assignment."""
    with live.sessions() as db:
        user, token = live.user(db)
        project = live.project(db, reviewers=[user], items=10, reviews_per_item=2)

    def tab() -> Any:
        return live.client(token).post(claim_url(project))

    responses = run_together([tab] * 8)

    assert [response.status_code for response in responses] == [200] * 8
    assert len({response.json()["id"] for response in responses}) == 1
    with live.sessions() as db:
        held = db.execute(
            select(Assignment.status).where(Assignment.project_id == project.id)
        ).scalars()
        assert list(held) == ["claimed"]
        taken = db.execute(
            select(func.sum(Item.slots_taken)).where(Item.project_id == project.id)
        ).scalar_one()
        assert taken == 1


def test_submitting_the_same_review_from_many_tabs_at_once_stores_it_once(live: Live) -> None:
    with live.sessions() as db:
        user, token = live.user(db)
        project = live.project(db, reviewers=[user], items=1, reviews_per_item=1)
    assignment = live.client(token).post(claim_url(project)).json()
    body = {"scores": scores_for(assignment), "comment": "once"}

    def tab() -> Any:
        return live.client(token).post(assignment_url(assignment["id"], "submit"), json=body)

    responses = run_together([tab] * 6)

    codes = Counter(response.status_code for response in responses)
    assert codes == {200: 1, 409: 5}
    assert {
        response.json()["error"]["code"] for response in responses if response.status_code == 409
    } == {"assignment_closed"}
    with live.sessions() as db:
        item = db.execute(select(Item).where(Item.project_id == project.id)).scalar_one()
        assert (item.status, item.slots_taken, item.submitted_count) == ("resolved", 1, 1)
        scores = db.execute(
            select(func.count()).select_from(Score).where(Score.item_id == item.id)
        ).scalar_one()
        finals = db.execute(
            select(func.count()).select_from(FinalScore).where(FinalScore.item_id == item.id)
        ).scalar_one()
        assert (scores, finals) == (3, 3)
        version = db.execute(
            select(Project.stats_version).where(Project.id == project.id)
        ).scalar_one()
        assert version == 1


@pytest.mark.parametrize("action", ["submit", "heartbeat"])
def test_a_lease_holder_racing_the_reclaim_of_their_lease_never_leaves_two_owners(
    live: Live, action: str
) -> None:
    """The holder acts at a moment when the lease still runs; at the same instant another
    reviewer claims at a moment when it has passed. Whichever takes the assignment's row lock
    first wins and the other sees the result: the item never has two live claims, a slot is
    never freed for a review that was accepted, and no accepted review is lost."""
    started = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
    in_time, too_late = started + timedelta(minutes=4), started + timedelta(minutes=6)

    for _ in range(12):
        with live.sessions() as db:
            (holder, holder_token), (rival, rival_token) = live.user(db), live.user(db)
            project = live.project(
                db, reviewers=[holder, rival], items=1, reviews_per_item=1, lease_minutes=5
            )
            item_id = db.execute(select(Item.id).where(Item.project_id == project.id)).scalar_one()
        held = live.client(holder_token, at=started).post(claim_url(project)).json()
        body = {"scores": scores_for(held)} if action == "submit" else None

        def holder_acts(
            token: str = holder_token, held: dict[str, Any] = held, body: Any = body
        ) -> Any:
            client = live.client(token, at=in_time)
            return client.post(assignment_url(held["id"], action), json=body)

        def rival_claims(token: str = rival_token, project: Project = project) -> Any:
            return live.client(token, at=too_late).post(claim_url(project))

        acted, rival_claim = run_together([holder_acts, rival_claims])

        with live.sessions() as db:
            item = db.execute(select(Item).where(Item.id == item_id)).scalar_one()
            claims = live_claims(db, item_id)
            scores = db.execute(
                select(func.count()).select_from(Score).where(Score.item_id == item_id)
            ).scalar_one()
        if acted.status_code == 200:
            # The holder was first: the lease question is settled in their favour.
            kept = "submitted" if action == "submit" else "claimed"
            assert (rival_claim.status_code, claims) == (204, [(holder.id, kept)])
        else:
            # The reclaim was first: the holder is told, and the rival owns the item.
            assert (acted.status_code, acted.json()["error"]["code"]) == (409, "lease_expired")
            assert (rival_claim.status_code, claims) == (200, [(rival.id, "claimed")])
        assert item.slots_taken == 1
        assert item.submitted_count == (1 if claims[0][1] == "submitted" else 0)
        assert scores == (3 if claims[0][1] == "submitted" else 0)


def test_claim_heartbeat_and_submit_are_each_one_transaction_that_commits(live: Live) -> None:
    """Not a race, but it needs real transactions to be seen. A request that reads its answer
    after committing opens a second transaction, which ends in ROLLBACK when the session
    closes, and psycopg drops the connection's prepared statements on every ROLLBACK. That
    cost about a third of the claim latency in scripts/bench.py."""
    with live.sessions() as db:
        user, token = live.user(db)
        project = live.project(db, reviewers=[user], items=1, reviews_per_item=1)
    client = live.client(token)
    ended: list[str] = []

    def committed(_connection: object) -> None:
        ended.append("commit")

    def rolled_back(_connection: object) -> None:
        ended.append("rollback")

    event.listen(live.engine, "commit", committed)
    event.listen(live.engine, "rollback", rolled_back)
    try:
        assignment = client.post(claim_url(project)).json()
        assert ended == ["commit"]

        beat = client.post(assignment_url(assignment["id"], "heartbeat"))
        assert (beat.status_code, ended) == (200, ["commit"] * 2)

        body = {"scores": scores_for(assignment)}
        submitted = client.post(assignment_url(assignment["id"], "submit"), json=body)
        assert (submitted.status_code, ended) == (200, ["commit"] * 3)
    finally:
        event.remove(live.engine, "commit", committed)
        event.remove(live.engine, "rollback", rolled_back)


def _owner_token(live: Live, db: Session, project: Project) -> str:
    owner, token = live.user(db)
    db.add(ProjectMember(project_id=project.id, user_id=owner.id, role="owner"))
    db.commit()
    return token


def _assert_books_balance(db: Session, project: Project) -> None:
    """Every item's counters say exactly what its assignments say."""
    for item in db.execute(select(Item).where(Item.project_id == project.id)).scalars():
        statuses = Counter(
            db.execute(select(Assignment.status).where(Assignment.item_id == item.id)).scalars()
        )
        assert item.slots_taken == statuses["claimed"] + statuses["submitted"], item.external_id
        assert item.submitted_count == statuses["submitted"], item.external_id
        assert item.slots_taken <= item.reviews_needed


@pytest.mark.parametrize("delay", [0.02, 0.08, 0.15, 0.25, 0.4, 0.6])
def test_archiving_while_reviewers_work_leaves_no_open_claim_behind(
    live: Live, delay: float
) -> None:
    """Archived means read-only: whatever the interleaving, once the archive request and every
    reviewer request have been answered, no claim is open in the project, nothing was written
    after a refusal, and the counters match the assignments."""
    reviewers = 12
    with live.sessions() as db:
        users = [live.user(db) for _ in range(reviewers)]
        project = live.project(
            db, reviewers=[user for user, _ in users], items=30, reviews_per_item=2
        )
        owner_token = _owner_token(live, db, project)

    def work(token: str) -> list[tuple[str, int, str]]:
        """Claim, save, submit, again and again; (step, status, error code) of every answer."""
        seen: list[tuple[str, int, str]] = []
        client = live.client(token)

        def note(step: str, response: Any) -> bool:
            code = "" if response.status_code < 400 else response.json()["error"]["code"]
            seen.append((step, response.status_code, code))
            return bool(response.status_code == 200)

        for _ in range(8):
            claimed = client.post(claim_url(project))
            if not note("claim", claimed):
                break
            mine = claimed.json()
            saved = client.put(assignment_url(mine["id"], "draft"), json={"comment": "x"})
            if not note("draft", saved):
                break
            done = client.post(
                assignment_url(mine["id"], "submit"),
                json={"scores": scores_for(mine, verdict=1)},
            )
            if not note("submit", done):
                break
        return seen

    def archive() -> list[tuple[str, int, str]]:
        # Any moment is a valid one to archive at: early, while the first claims are being
        # made, and later, when reviews are being saved and submitted.
        time.sleep(delay)
        response = live.client(owner_token).post(f"{API}/projects/{project.id}/archive")
        return [("archive", response.status_code, "")]

    results = run_together([partial(work, token) for _, token in users] + [archive])

    assert results[-1] == [("archive", 200, "")]
    answers = Counter(answer for seen in results[:-1] for answer in seen)
    allowed = {
        ("claim", 200, ""),
        ("claim", 204, ""),
        ("claim", 409, "project_not_active"),
        ("draft", 200, ""),
        ("draft", 409, "project_archived"),
        ("submit", 200, ""),
        ("submit", 409, "project_archived"),
    }
    assert set(answers) <= allowed, answers
    with live.sessions() as db:
        open_claims = db.execute(
            select(func.count())
            .select_from(Assignment)
            .where(Assignment.project_id == project.id, Assignment.status == "claimed")
        ).scalar_one()
        assert open_claims == 0
        _assert_books_balance(db, project)
        # Every review the API accepted is stored, and none it refused.
        submitted = db.execute(
            select(func.count())
            .select_from(Assignment)
            .where(Assignment.project_id == project.id, Assignment.status == "submitted")
        ).scalar_one()
        assert submitted == answers[("submit", 200, "")]


@pytest.mark.parametrize("round_", range(6))
def test_removing_a_reviewer_while_they_submit_ends_one_way_or_the_other(
    live: Live, round_: int
) -> None:
    """The submit and the removal race. Either the review is in (and stays), or the claim was
    ended; never a claimed assignment of someone who is no longer in the project, and never a
    deadlock between the two (they take the project and assignment locks in opposite orders
    unless the removal ends the claim in a transaction of its own)."""
    with live.sessions() as db:
        (reviewer, token), (other, _) = live.user(db), live.user(db)
        project = live.project(db, reviewers=[reviewer, other], items=1, reviews_per_item=2)
        owner_token = _owner_token(live, db, project)
    client = live.client(token)
    mine = client.post(claim_url(project)).json()

    def submit() -> int:
        return client.post(
            assignment_url(mine["id"], "submit"), json={"scores": scores_for(mine, verdict=1)}
        ).status_code

    def remove() -> int:
        return (
            live.client(owner_token)
            .delete(f"{API}/projects/{project.id}/members/{reviewer.id}")
            .status_code
        )

    submitted, removed = run_together([submit, remove])

    assert removed == 204
    assert submitted in (200, 404)
    with live.sessions() as db:
        status = db.execute(
            select(Assignment.status).where(Assignment.id == mine["id"])
        ).scalar_one()
        assert status == ("submitted" if submitted == 200 else "expired")
        _assert_books_balance(db, project)
