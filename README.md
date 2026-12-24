# blind-review-desk

> **Status: v0.2.0.** Projects, rubrics, imports and the review loop work end to end: reviewers
> claim, score and submit items. Agreement analytics, adjudication and export were specified
> but are **not built**, and no further milestone is planned; see
> [What works today](#what-works-today).
>
> The project was started under the name `kappa-desk`. That name still appears in the code,
> the Docker services and the specification.

blind-review-desk is a review desk where a team scores AI-generated outputs against a rubric
without seeing which model wrote them. It hands out review work safely under concurrency and
marks the items reviewers disagree on. The original goal also included measuring reviewer
agreement and an adjudication screen; those parts were not built.

Why build it: judging model output by hand is easy to do badly. Reviewers see which model wrote
what, two people grab the same item, and nobody knows whether a score reflects the output or the
reviewer. This project treats the first two as engineering problems: blind labels and leased
work items. Agreement statistics (the "kappa" in the original name) were the planned third
part.

## What works today

Implemented in v0.2.0 (Milestones 1 and 2):

- Sign-in with cookie sessions, a CSRF header check, and lockout after five failed attempts.
- Projects with a draft, active, archived life cycle, per-project settings, and members with
  the roles owner, reviewer and adjudicator. An archived project is read-only.
- A rubric builder (ordinal and nominal criteria, weights, keyboard reordering); publishing a
  project freezes its rubric, after which only the wording can be edited.
- JSONL import of prompt/response items, strict or skip-invalid, with a per-line error report
  and an import history.
- An item browser with keyset pagination and filters, for owners, adjudicators and admins.
- **The review loop:** a reviewer claims the next item under a lease, scores it against the
  rubric by keyboard, and submits. Drafts are saved as they type. Skip gives the item to
  someone else. In a blind project the reviewer never receives the model label.
- When an item has all its reviews, the API computes how much they disagree and either
  resolves the item with consensus scores or marks it as needing adjudication.
- A reviewer home with the queue counts and the history of submitted reviews.
- A user administration screen for administrators, and a status filter on the project list.

Specified but not built (see [docs/SPEC.md](docs/SPEC.md)):

- **Milestone 3:** agreement statistics (Cohen's and Fleiss' kappa, Krippendorff's alpha),
  the adjudication screen, export, the item detail page, and performance hardening.

So items are routed to adjudication and counted, but nobody can adjudicate them,
and there are no agreement figures beyond the per-item disagreement that does the routing.

## The review loop

1. An owner publishes a project and imports items. Each item needs `reviews_per_item` reviews.
2. A reviewer opens the project and presses "Start reviewing". The API hands them the next
   item: highest priority first, never one they already reviewed, never a slot someone else
   holds. The claim carries a lease (30 minutes by default, set per project).
3. They score each criterion and write rationales where the rubric requires one. Every change
   is saved as a draft 0.8 s after the last keystroke; the page shows "Saving…", "Saved" or
   "Offline, will retry". While the tab is visible the lease is extended every minute.
4. Submit stores the review and claims the next item. Skip returns the item to the queue and
   keeps it behind every other item for that reviewer.
5. If the lease runs out (a closed laptop), the item goes back to the queue. When the same
   reviewer claims it again, the saved draft is back.
6. The last review of an item triggers the disagreement computation and the routing.

### Keyboard shortcuts in the workspace

| Keys | Effect |
|---|---|
| `1` … `9`, `0` | choose that option of the current criterion (`0` is the tenth) |
| `j` or Down, `k` or Up | next, previous criterion |
| Left / Right | change the value while a value has focus |
| `r` | write the rationale of the current criterion |
| `Ctrl+Enter` / `Cmd+Enter` | submit and go to the next item (works in text fields too) |
| `s` | skip the item (asks first when something was entered) |
| `Esc` | leave a text field, so the keys work again |
| `?` | show this list |

Single-letter shortcuts are off while typing in a field and while a dialog is open. The full
keyboard map of the app is in [docs/frontend.md](docs/frontend.md).

## Concurrency design

The queue has to stay correct when many reviewers claim at the same moment, and it must not
slow down as a project grows. Both come from one decision: **the claim is a single SQL
statement on a partial index.**

```sql
SELECT i.id FROM items i
WHERE i.project_id = :project AND i.status = 'open'
  AND i.slots_taken < i.reviews_needed
  AND NOT EXISTS (SELECT 1 FROM assignments a            -- not one of mine
                  WHERE a.item_id = i.id AND a.reviewer_id = :me
                    AND a.status IN ('claimed', 'submitted'))
ORDER BY i.priority DESC, i.id
LIMIT 1
FOR UPDATE OF i SKIP LOCKED
```

The same statement then takes a slot on the item and inserts the assignment with its lease.

- `SKIP LOCKED`: two reviewers claiming at once do not wait for each other; each takes the
  first row the other has not locked.
- `ix_items_claimable` is a partial index holding only items that still need a review, in
  queue order, so the scan reads a handful of index entries however large the project is, and
  needs no sort.
- `slots_taken <= reviews_needed` is a check constraint, and two partial unique indexes allow
  one live assignment per reviewer and item, and one item in progress per reviewer and
  project. If the query were wrong, the database would refuse the row.
- Leases instead of locks held across requests: an abandoned item returns to the queue when
  its lease runs out; the next claim reclaims lapsed leases first.
- Before answering "nothing left", the pick runs once more without `SKIP LOCKED`, so a
  reviewer is not told the queue is empty while the last item is merely locked for an instant.
- Every writer locks assignment rows, then item rows, then the project row. One order, no
  deadlocks.
- Submit locks the assignment first: a double click or a retry cannot store a review twice.

This is tested with real threads against a real PostgreSQL (`backend/tests/api/
test_queue_concurrency.py`): 20 reviewers claim and submit 50 items needing 2 reviews until
the queue is empty, and then there are exactly 100 reviews, 2 per item, no reviewer twice on
an item, and no 5xx. The races with lease expiry, double submit, archiving and removal of a
member each have their own test.

### Measured

`backend/scripts/bench.py`, 50,000 items in one project, on the development laptop (Docker
Desktop VM with 10 CPUs and 7.7 GiB, PostgreSQL 16.16, API, database and load generator on the
same machine, which was busy with other work: load average 2 to 14 during these runs).
Measured on the v0.2.0 code, 2026-12-24:

| Configuration | Claim p50 | p95 | p99 | Database executing, per request |
|---|---|---|---|---|
| 1 API process, 1 client | 4.4 to 5.4 ms | 5.7 to 9.3 ms | 9.4 to 11.0 ms | 0.9 to 1.6 ms |
| 8 API processes, 32 clients, no think time (three runs) | 31.3 to 33.4 ms | 48.0, 51.6, 55.9 ms | 57.2 to 95.3 ms | 16 to 20 ms |
| 4 API processes, 32 clients | 67.0 ms | 98.1 ms | 146.9 ms | 8.3 ms |
| 1 API process, 32 clients | 155.4 ms | 246.4 ms | 318.2 ms | 4.4 ms |

- The query that picks the item takes 0.12 to 0.17 ms at 50,000 items (Index Scan on
  `ix_items_claimable`; the plan is in [docs/backend.md](docs/backend.md)).
- One claim costs about 5 ms, about 1 ms of it in the database. The rest is the application.
- Under contention the limit is the application, not the database: one Python process serves
  one request at a time, so latency follows `clients / processes`.
- The specification's target for the contended case (p95 <= 50 ms with 8 processes and 32
  clients, on an idle machine) is **not demonstrated**: the machine was not idle, and the same
  code measured between 32 and 66 ms p95 over nine runs that day. The other two targets (the scan in
  <= 1 ms; one client p95 <= 15 ms) are met.

```sh
docker compose run --rm api uv run python scripts/bench.py                                  # 8 processes, 32 clients
docker compose run --rm api uv run python scripts/bench.py --servers 1 --clients 1 --claims 600
```

## Architecture

```
browser ── React SPA (Vite dev server, proxies /api) ── FastAPI ── PostgreSQL 16
```

- **API** (`backend/app`): routers (HTTP and authorisation) call services (rules and
  transactions), which call repositories (SQL). Every request body is a strict Pydantic model;
  every error is one JSON envelope with a code, a message, per-field details and a request id.
- **Web** (`frontend/src`): a typed API client and TanStack Query hooks under `api/`, one folder
  per feature under `features/`, shared accessible components under `components/`.
- **Contract**: [docs/SPEC.md](docs/SPEC.md) sections 3.4 to 3.4.2, mirrored in
  `frontend/src/api/types.ts`. `docs/openapi.json` is generated from the API, `make check` fails
  when it is stale, and the frontend tests validate every mocked response against it, so the
  mock API used in tests cannot drift from the real one unnoticed.

More detail: [docs/backend.md](docs/backend.md), [docs/frontend.md](docs/frontend.md), and the
milestone reviews, which record what was decided and what is still open:
[Milestone 1](docs/reviews/m1-review.md), [Milestone 2](docs/reviews/m2-review.md).

## Stack

| Part | Technology |
|---|---|
| API | Python 3.12, FastAPI, SQLAlchemy 2 (sync, psycopg 3), Alembic, Pydantic v2, `uv` |
| Database | PostgreSQL 16 |
| Web | React 18, TypeScript (strict), Vite, React Router 6, TanStack Query 5, react-hook-form + zod, CSS Modules |
| Tests | pytest against real PostgreSQL; Vitest, Testing Library, MSW, axe |
| Tooling | ruff, mypy `--strict`, ESLint, Prettier, GitHub Actions, Docker Compose |

Why this stack: [docs/decisions/0001-stack.md](docs/decisions/0001-stack.md).

## How to run

The only requirements are Docker and `make`. Node.js and Python are **not** needed on the host:
every command runs in a container.

```sh
make up        # build and start db, api and web; waits until all three are healthy
make smoke     # sign in, publish a project, import items, claim, save a draft and submit, through the web proxy
make down      # stop (make reset also deletes the database volume)
```

`make up` applies the database migrations and, on an empty database, loads the demo data.
`make be-seed` wipes and reloads it. `docker compose up --build` does the same as `make up` in
the foreground.

### Demo accounts

All demo accounts share the password `kappa-desk-demo` (the `SEED_PASSWORD` default; local demo
data only).

| Account | Role |
|---|---|
| `admin@kappa.test` | Administrator: sees every project, manages users |
| `olivia@kappa.test`, `omar@kappa.test` | Owners of the two seeded projects |
| `rita@kappa.test` and five more (`ravi`, `rosa`, `ruben`, `ren`, `ria`) | Reviewers |
| `adele@kappa.test` | Adjudicator |

The seed creates two projects:

- **Summarisation quality, spring batch** (active, blind): 600 items with the external ids
  `summary-0001` to `summary-0600`, written by three models in an order that does not follow
  the ids, `reviews_per_item = 3`, a rubric of four criteria, and 1,500 reviews already submitted
  by the six reviewers (250 each) over a simulated two weeks. That leaves 262 items resolved,
  238 awaiting adjudication and 100 still open: sign in as `rita@kappa.test` and press
  "Start reviewing".
- A draft project with a rubric and no items, to try publishing and importing.

| Service | URL | Host port |
|---|---|---|
| Web app | http://localhost:5173 | 5173 |
| API | http://localhost:8000/api/v1/healthz | 8000 |
| PostgreSQL | `postgresql://kappa:kappa@localhost:54329/kappa` | 54329 |

If a port is taken, copy `.env.example` to `.env` and change `WEB_PORT`, `API_PORT` or `DB_PORT`.

## Development

```sh
make help          # list every target
make check         # lint, type-check, OpenAPI currency check and tests on both sides (what CI runs)

make be-lint       # ruff check + ruff format --check
make be-typecheck  # mypy --strict
make be-test       # pytest against the kappa_test database, with the coverage gates

make fe-lint       # eslint (zero warnings) + prettier --check
make fe-typecheck  # tsc --noEmit
make fe-test       # vitest
make fe-build      # production bundle
make fe-mock       # web app alone, against the MSW mock API
```

Adding a dependency:

```sh
# frontend: updates package.json and package-lock.json, then refresh the container's node_modules
docker run --rm -v "$PWD/frontend:/app" -w /app node:22-alpine npm install <pkg>
make fe-install

# backend: edit backend/pyproject.toml, then
make be-lock
```

The underlying `docker compose run ...` commands are listed in
[docs/SPEC.md](docs/SPEC.md) section 4.

## Quality

@@README_QUALITY@@

## Repository layout

```
backend/    FastAPI application, Alembic migrations, tests
frontend/   React application, MSW mocks, tests
db/init/    first-start SQL (creates the test database and the citext extension)
docs/       SPEC.md (build spec), openapi.json (generated), backend.md, frontend.md,
            ADRs under decisions/, milestone reviews under reviews/
scripts/    smoke.sh (backend/scripts/bench.py is the claim benchmark)
```

## Contributing

Branch naming, commit style and the definition of done are in [CONTRIBUTING.md](CONTRIBUTING.md).

## How this was built

Built by Adarsh Tiwari with AI coding assistance (Claude).

## License

[MIT](LICENSE)
