"""Claim latency under contention (docs/SPEC.md, Milestone 2 acceptance 5).

Seeds a throw-away project with 50,000 items, prints the plan of the claim's candidate scan, then
lets 32 HTTP clients claim and submit in a loop against a real server and reports the latency of
the claim requests. Everything it creates is deleted at the end.

It reports two things separately, because they have different owners:

- what the database did, taken from PostgreSQL's own counters (``pg_stat_database``): the time
  it spent executing SQL per request, the time it sat in an open transaction waiting for the
  application, and how many transactions ended in COMMIT and in ROLLBACK;
- what a client saw: the latency of the claim request, which adds the application (Python, one
  request at a time per process) and the queue in front of it.

``--reads N`` adds N ``GET queue/summary`` requests to every claim-and-submit cycle, the way the
web app mixes reads into the loop; the default measures claims and submits alone.

    docker compose exec api uv run python scripts/bench.py            # the numbers in the docs
    docker compose exec api uv run python scripts/bench.py --help

By default the benchmark starts API servers of its own, because the development server of
docker-compose.yml is one process with the reloader on and would measure that instead of the
claim. It starts ``--servers`` single-process uvicorn servers on consecutive ports and spreads the
clients over them round-robin, the way a load balancer spreads connections over the instances
behind it. One ``uvicorn --workers N`` does not do that for a benchmark: the clients keep their
connections open, and all of them were accepted by the same worker process when this was tried,
so the run measured one Python process and its GIL however many workers there were.
``--base-url`` (repeatable) measures servers that are already running instead.

The numbers depend on the machine and on what else it is doing; the script prints the hardware
it saw, and a result is only comparable with one taken on the same machine.
"""

import argparse
import http.client
import json
import os
import platform
import statistics
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import urlsplit

from sqlalchemy import Engine, create_engine, text

BACKEND_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_ROOT))

from app import security  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.deps import CSRF_HEADER, CSRF_HEADER_VALUE, SESSION_COOKIE  # noqa: E402
from app.repos.assignments import CANDIDATE_SCAN, NOT_SKIPPED  # noqa: E402

API = "/api/v1"
HEADERS = {CSRF_HEADER: CSRF_HEADER_VALUE, "Content-Type": "application/json"}
PROJECT_NAME = "Claim benchmark (temporary)"
EMAIL_DOMAIN = "bench.kappa.test"
# docs/SPEC.md, Milestone 2 acceptance 5. Two statements with their configuration:
# one client against one process is the cost of a claim itself, and holds on a busy machine;
# 32 clients with no think time against 8 processes measures mostly how many processes the
# machine can run at once, and is only meaningful on a machine that is doing nothing else.
P95_ALONE_MS = 15.0
P95_CONTENDED_MS = 50.0
SCAN_TARGET_MS = 1.0
VERDICT_LABELS = [
    {"value": 0, "label": "Publish"},
    {"value": 1, "label": "Edit"},
    {"value": 2, "label": "Reject"},
]


@dataclass(frozen=True, slots=True)
class World:
    project_id: int
    reviewer_ids: list[int]
    tokens: list[str]


def cleanup(engine: Engine) -> None:
    """Remove what a run created (also what an interrupted earlier run left behind)."""
    with engine.begin() as db:
        db.execute(text("DELETE FROM projects WHERE name = :name"), {"name": PROJECT_NAME})
        db.execute(
            text("DELETE FROM users WHERE email LIKE :pattern"), {"pattern": f"%@{EMAIL_DOMAIN}"}
        )


def seed(engine: Engine, *, items: int, clients: int) -> World:
    """One active project: 4 criteria, ``items`` open items needing 2 reviews, one reviewer and
    one signed-in session per client. Rows are inserted set-wise, not through the API: the
    import is not what is measured."""
    now = datetime.now(UTC)
    with engine.begin() as db:
        user_ids: list[int] = list(
            db.execute(
                text(
                    """
                    INSERT INTO users (email, display_name, password_hash)
                    SELECT 'bench-' || n || '@' || :domain, 'Bench ' || n, 'no-password'
                    FROM generate_series(0, :clients) AS n
                    RETURNING id
                    """
                ),
                {"domain": EMAIL_DOMAIN, "clients": clients},
            ).scalars()
        )
        owner_id, reviewer_ids = user_ids[0], user_ids[1:]
        tokens = [security.new_session_token() for _ in reviewer_ids]
        db.execute(
            text(
                "INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at, expires_at)"
                " VALUES (:user_id, :token_hash, :now, :now, :expires_at)"
            ),
            [
                {
                    "user_id": user_id,
                    "token_hash": security.token_digest(token),
                    "now": now,
                    "expires_at": now + timedelta(days=1),
                }
                for user_id, token in zip(reviewer_ids, tokens, strict=True)
            ],
        )
        project_id: int = db.execute(
            text(
                "INSERT INTO projects (name, status, reviews_per_item, created_by)"
                " VALUES (:name, 'active', 2, :owner) RETURNING id"
            ),
            {"name": PROJECT_NAME, "owner": owner_id},
        ).scalar_one()
        db.execute(
            text(
                "INSERT INTO project_members (project_id, user_id, role)"
                " SELECT :project, id, CASE WHEN id = :owner THEN 'owner' ELSE 'reviewer' END"
                "::member_role FROM users WHERE id = ANY(:users)"
            ),
            {"project": project_id, "owner": owner_id, "users": user_ids},
        )
        db.execute(
            text(
                """
                INSERT INTO criteria
                    (project_id, position, key, title, kind, scale_min, scale_max, labels,
                     rationale_required)
                VALUES
                    (:p, 1, 'accuracy', 'Accuracy', 'ordinal', 1, 5, '[]', false),
                    (:p, 2, 'coverage', 'Coverage', 'ordinal', 1, 5, '[]', false),
                    (:p, 3, 'fluency', 'Fluency', 'ordinal', 1, 5, '[]', false),
                    (:p, 4, 'verdict', 'Verdict', 'nominal', 0, 2, CAST(:labels AS jsonb), true)
                """
            ),
            {"p": project_id, "labels": json.dumps(VERDICT_LABELS)},
        )
        batch_id: int = db.execute(
            text(
                "INSERT INTO import_batches"
                " (project_id, uploaded_by, filename, total_lines, accepted, rejected)"
                " VALUES (:p, :owner, 'bench.jsonl', :n, :n, 0) RETURNING id"
            ),
            {"p": project_id, "owner": owner_id, "n": items},
        ).scalar_one()
        db.execute(
            text(
                """
                INSERT INTO items
                    (project_id, batch_id, external_id, prompt, response, model_label, priority,
                     reviews_needed)
                SELECT :p, :batch, 'bench-' || n,
                       'Summarise this article in two sentences. ' || repeat('lorem ipsum ', 40),
                       'In short: ' || repeat('dolor sit amet ', 12),
                       'model-' || (n % 3), (n % 5), 2
                FROM generate_series(1, :n) AS n
                """
            ),
            {"p": project_id, "batch": batch_id, "n": items},
        )
    analyze(engine)
    return World(project_id=project_id, reviewer_ids=reviewer_ids, tokens=tokens)


def analyze(engine: Engine) -> None:
    """Fresh planner statistics, as autovacuum keeps them on a database that is in use."""
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as db:
        db.execute(text("ANALYZE items"))
        db.execute(text("ANALYZE assignments"))


def explain_candidate_scan(engine: Engine, world: World) -> str:
    """EXPLAIN (ANALYZE, BUFFERS) of step 3 of the claim, as the application runs it."""
    statement = text(
        "EXPLAIN (ANALYZE, BUFFERS) "
        + CANDIDATE_SCAN.format(kept_away_by=NOT_SKIPPED, on_locked="SKIP LOCKED")
    )
    with engine.connect() as db:
        rows = db.execute(
            statement, {"project_id": world.project_id, "reviewer_id": world.reviewer_ids[0]}
        ).all()
        db.rollback()  # EXPLAIN ANALYZE really took the row lock; give it back
    return "\n".join(str(row[0]) for row in rows)


def execution_ms(plan: str) -> float | None:
    """The "Execution Time" line of an EXPLAIN ANALYZE."""
    for line in plan.splitlines():
        if line.startswith("Execution Time:"):
            return float(line.split()[2])
    return None


class Server:
    """One API server of our own: a single uvicorn process, no reloader."""

    def __init__(self, *, port: int) -> None:
        self.base_url = f"http://127.0.0.1:{port}"
        self.process = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.main:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
                "--log-level",
                "warning",
                "--no-access-log",
            ],
            cwd=BACKEND_ROOT,
            env=os.environ | {"DATABASE_URL": get_settings().database_url},
        )

    def wait_until_ready(self, timeout: float = 120.0) -> None:
        deadline = time.monotonic() + timeout
        url = urlsplit(self.base_url)
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError("a benchmark server exited during start-up")
            try:
                connection = http.client.HTTPConnection(url.hostname or "", url.port, timeout=2)
                connection.request("GET", f"{API}/healthz")
                if connection.getresponse().status == 200:
                    return
            except OSError:
                pass
            time.sleep(0.2)
        raise RuntimeError("a benchmark server did not become ready")

    def stop(self) -> None:
        self.process.terminate()
        try:
            self.process.wait(timeout=20)
        except subprocess.TimeoutExpired:
            self.process.kill()


@dataclass(slots=True)
class ClientResult:
    claim_ms: list[float]
    errors: list[str]
    # Every request this client sent, warm-up included: what the database counters cover.
    requests: int = 0
    other_ms: float = 0.0


@dataclass(frozen=True, slots=True)
class DatabaseCounters:
    """PostgreSQL's own account of the current database (``pg_stat_database``)."""

    active_ms: float
    idle_in_transaction_ms: float
    commits: int
    rollbacks: int

    def since(self, earlier: "DatabaseCounters") -> "DatabaseCounters":
        return DatabaseCounters(
            active_ms=self.active_ms - earlier.active_ms,
            idle_in_transaction_ms=self.idle_in_transaction_ms - earlier.idle_in_transaction_ms,
            commits=self.commits - earlier.commits,
            rollbacks=self.rollbacks - earlier.rollbacks,
        )


def database_counters(engine: Engine, *, settle: float) -> DatabaseCounters:
    """Read the counters once every backend has reported.

    A backend adds its numbers when it exits, or at the latest about ten seconds after it went
    idle. ``settle`` is how long to wait for that: short when the backends that did the work
    are gone (our own servers, stopped), long when they are still pooled somewhere.
    """
    engine.dispose()
    time.sleep(settle)
    with engine.connect() as db:
        row = db.execute(
            text(
                "SELECT active_time, idle_in_transaction_time, xact_commit, xact_rollback"
                " FROM pg_stat_database WHERE datname = current_database()"
            )
        ).one()
    engine.dispose()
    return DatabaseCounters(float(row[0]), float(row[1]), int(row[2]), int(row[3]))


def _review(assignment: dict[str, object]) -> bytes:
    criteria = assignment["criteria"]
    assert isinstance(criteria, list)
    scores = {
        str(criterion["id"]): {
            "value": criterion["scale_min"] + 1,
            "rationale": "benchmark" if criterion["rationale_required"] else "",
        }
        for criterion in criteria
    }
    return json.dumps({"scores": scores, "comment": ""}).encode()


def run_client(
    base_url: str,
    world: World,
    token: str,
    *,
    warm_up: int,
    measured: int,
    reads: int,
    start: threading.Barrier,
    result: ClientResult,
) -> None:
    """One reviewer: claim (timed), submit, ``reads`` reads of the queue summary, again. A
    keep-alive connection, like a browser's."""
    url = urlsplit(base_url)
    connection = http.client.HTTPConnection(url.hostname or "", url.port, timeout=60)
    headers = HEADERS | {"Cookie": f"{SESSION_COOKIE}={token}"}
    claim_path = f"{API}/projects/{world.project_id}/assignments/claim"
    summary_path = f"{API}/projects/{world.project_id}/queue/summary"

    def call(method: str, path: str, body: bytes | None = None) -> tuple[int, bytes, float]:
        began = time.perf_counter()
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        payload = response.read()
        result.requests += 1
        return response.status, payload, (time.perf_counter() - began) * 1000

    def post(path: str, body: bytes | None = None) -> tuple[int, bytes, float]:
        return call("POST", path, body)

    def one_review(*, record: bool) -> bool:
        status, payload, elapsed_ms = post(claim_path)
        if status != 200:
            result.errors.append(f"claim answered {status}: {payload[:200]!r}")
            return False
        if record:
            result.claim_ms.append(elapsed_ms)
        assignment = json.loads(payload)
        status, payload, elapsed_ms = post(
            f"{API}/assignments/{assignment['id']}/submit", _review(assignment)
        )
        if status != 200:
            result.errors.append(f"submit answered {status}: {payload[:200]!r}")
            return False
        if record:
            result.other_ms += elapsed_ms
        for _ in range(reads):
            status, payload, elapsed_ms = call("GET", summary_path)
            if status != 200:
                result.errors.append(f"summary answered {status}: {payload[:200]!r}")
                return False
            if record:
                result.other_ms += elapsed_ms
        return True

    try:
        for _ in range(warm_up):
            if not one_review(record=False):
                return
        start.wait(timeout=300)
        for _ in range(measured):
            if not one_review(record=True):
                return
    except (OSError, http.client.HTTPException, threading.BrokenBarrierError) as exc:
        result.errors.append(f"{type(exc).__name__}: {exc}")
    finally:
        connection.close()


def percentile(sorted_values: list[float], share: float) -> float:
    """Nearest-rank percentile: the smallest value with at least ``share`` of the sample at or
    below it."""
    rank = max(1, -(-len(sorted_values) * share // 1))
    return sorted_values[int(rank) - 1]


def check_invariants(engine: Engine, world: World) -> list[str]:
    """What must hold after any amount of concurrent claiming."""
    with engine.connect() as db:
        over_assigned: int = db.execute(
            text(
                """
                SELECT count(*) FROM items i
                WHERE i.project_id = :p AND (
                    i.slots_taken > i.reviews_needed
                    OR i.slots_taken <> (SELECT count(*) FROM assignments a
                                         WHERE a.item_id = i.id
                                           AND a.status IN ('claimed', 'submitted')))
                """
            ),
            {"p": world.project_id},
        ).scalar_one()
        repeated: int = db.execute(
            text(
                """
                SELECT count(*) FROM (
                    SELECT item_id, reviewer_id FROM assignments
                    WHERE project_id = :p AND status IN ('claimed', 'submitted')
                    GROUP BY item_id, reviewer_id HAVING count(*) > 1) AS repeats
                """
            ),
            {"p": world.project_id},
        ).scalar_one()
    problems = []
    if over_assigned:
        problems.append(f"{over_assigned} items have a wrong slot count")
    if repeated:
        problems.append(f"{repeated} (item, reviewer) pairs are assigned twice")
    return problems


def hardware() -> str:
    memory = ""
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemTotal"):
                memory = f", {int(line.split()[1]) / 1024 / 1024:.1f} GiB RAM"
    except OSError:
        pass
    load = ", ".join(f"{value:.2f}" for value in os.getloadavg())
    return (
        f"{os.cpu_count()} CPUs visible ({platform.machine()}){memory}, "
        f"load average {load} (1, 5, 15 min)"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--items", type=int, default=50_000)
    parser.add_argument("--clients", type=int, default=32)
    parser.add_argument("--claims", type=int, default=150, help="measured claims per client")
    parser.add_argument("--warm-up", type=int, default=5, help="unmeasured claims per client")
    parser.add_argument(
        "--reads",
        type=int,
        default=0,
        help="GET queue/summary requests added to every claim-and-submit cycle",
    )
    parser.add_argument("--servers", type=int, default=8, help="API server processes we start")
    parser.add_argument("--port", type=int, default=8100, help="port of our first server")
    parser.add_argument(
        "--base-url",
        action="append",
        help="measure this running server instead of our own (repeat to spread the clients)",
    )
    args = parser.parse_args()

    engine = create_engine(get_settings().database_url)
    cleanup(engine)
    print(f"Seeding {args.items} items and {args.clients} reviewers ...", flush=True)
    world = seed(engine, items=args.items, clients=args.clients)
    servers: list[Server] = []
    exit_code = 0
    try:
        if not args.base_url:
            servers += [Server(port=args.port + index) for index in range(args.servers)]
            for server in servers:
                server.wait_until_ready()
        base_urls = args.base_url or [server.base_url for server in servers]
        # Seeding is done and reported; from here the counters move with the requests only.
        before = database_counters(engine, settle=1.5)

        results = [ClientResult([], []) for _ in world.tokens]
        start = threading.Barrier(args.clients)
        threads = [
            threading.Thread(
                target=run_client,
                args=(base_urls[index % len(base_urls)], world, token),
                kwargs={
                    "warm_up": args.warm_up,
                    "measured": args.claims,
                    "reads": args.reads,
                    "start": start,
                    "result": result,
                },
            )
            for index, (token, result) in enumerate(zip(world.tokens, results, strict=True))
        ]
        began = time.perf_counter()
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        elapsed = time.perf_counter() - began

        # Our own servers are stopped first: their database sessions report as they exit.
        # Servers that are not ours keep theirs pooled, and report within about ten seconds.
        for server in servers:
            server.stop()
        database = database_counters(engine, settle=12.0 if args.base_url else 1.5).since(before)

        # After the run: every reviewer has reviewed items that still have a free slot, which
        # is exactly the "s" of the performance statement.
        analyze(engine)
        plan = explain_candidate_scan(engine, world)
        print("\nEXPLAIN (ANALYZE, BUFFERS) of the candidate scan (claim step 3):\n")
        print(plan)
        if "ix_items_claimable" not in plan or "Seq Scan" in plan:
            print("\nFAIL: the scan does not use ix_items_claimable alone.")
            exit_code = 1
        scan_ms = execution_ms(plan)

        errors = [error for result in results for error in result.errors]
        latencies = sorted(value for result in results for value in result.claim_ms)
        problems = check_invariants(engine, world)
        with engine.connect() as db:
            version: str = db.execute(text("SHOW server_version")).scalar_one()
        print("\nSetup")
        print(f"  items:    {args.items} in one project, 2 reviews per item")
        print(f"  clients:  {args.clients} concurrent HTTP clients, keep-alive, no think time")
        cycle = "claim, submit" + (f", {args.reads} x GET queue/summary" if args.reads else "")
        print(f"  cycle:    {cycle}")
        if args.base_url:
            target = ", ".join(args.base_url)
        else:
            target = f"{len(servers)} uvicorn processes of our own, clients spread round-robin"
        print(f"  server:   {target}")
        print(f"  database: PostgreSQL {version}")
        print(f"  machine:  {hardware()}")
        if scan_ms is not None:
            print("\nCandidate scan in the database (the plan above)")
            if args.clients == 1:
                # One reviewer did every review of the run, so every leading item of the index
                # is one they have reviewed: the "s" of the performance statement at its worst.
                print(
                    f"  execution: {scan_ms:.3f} ms, after skipping every item this one"
                    " reviewer has already reviewed (no target: this is the worst case for s)"
                )
            else:
                verdict = "met" if scan_ms <= SCAN_TARGET_MS else "MISSED"
                print(
                    f"  execution: {scan_ms:.3f} ms; target <= {SCAN_TARGET_MS:.0f} ms: {verdict}"
                )
        print("\nClaim latency (POST /assignments/claim, request sent to response read)")
        if latencies:
            print(f"  requests: {len(latencies)} measured in {elapsed:.1f} s wall time")
            print(f"  p50:      {percentile(latencies, 0.50):.1f} ms")
            print(f"  p95:      {percentile(latencies, 0.95):.1f} ms")
            print(f"  p99:      {percentile(latencies, 0.99):.1f} ms")
            print(f"  mean:     {statistics.fmean(latencies):.1f} ms, max {latencies[-1]:.1f} ms")
            p95 = percentile(latencies, 0.95)
            if args.clients == 1:
                verdict = "met" if p95 <= P95_ALONE_MS else "MISSED"
                print(f"  target:   p95 <= {P95_ALONE_MS:.0f} ms for one client: {verdict}")
            else:
                verdict = "met" if p95 <= P95_CONTENDED_MS else "missed"
                print(
                    f"  target:   p95 <= {P95_CONTENDED_MS:.0f} ms on an idle machine with 8"
                    f" processes and 32 clients: {verdict} in this run (load average above)"
                )
        sent = sum(result.requests for result in results)
        if sent:
            measured = len(latencies) * (2 + args.reads)
            mean_all = (
                (sum(latencies) + sum(result.other_ms for result in results)) / measured
                if measured
                else 0.0
            )
            executing = database.active_ms / sent
            waiting = database.idle_in_transaction_ms / sent
            print(f"\nDatabase (pg_stat_database, all {sent} requests, warm-up included)")
            print(f"  executing SQL:        {executing:.2f} ms per request (mean)")
            print(
                f"  idle in transaction:  {waiting:.2f} ms per request (mean): a transaction"
                " open, waiting for the application"
            )
            print(
                f"  transactions:         {database.commits / sent:.2f} COMMIT and"
                f" {database.rollbacks / sent:.2f} ROLLBACK per request"
            )
            if mean_all:
                share = 100 * executing / mean_all
                print(
                    f"  share:                {share:.0f}% of the mean request latency of"
                    f" {mean_all:.1f} ms (every request of the cycle); the rest is the"
                    " application and waiting for it"
                )
        for problem in problems:
            print(f"FAIL: {problem}")
        for error in errors[:10]:
            print(f"FAIL: {error}")
        if errors or problems or not latencies:
            exit_code = 1
        else:
            print("  checks:   no failed request, no over-assigned item, no repeated pair")
    finally:
        for server in servers:
            server.stop()
        cleanup(engine)
        engine.dispose()
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
