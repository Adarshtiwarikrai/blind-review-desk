# kappa-desk

> **Status: v0.1.0, Milestone 1 of 3.** Accounts, projects, rubrics and imports work end to end.
> Reviewing, agreement analytics and adjudication are specified but **not built yet**; see
> [What works today](#what-works-today).

kappa-desk is a blind review desk where a team scores AI-generated outputs against a rubric. The
goal is a system that hands out review work safely under concurrency, measures how much the
reviewers agree, and sends only the genuinely contested items to an adjudicator.

Why build it: judging model output by hand is easy to do badly. Reviewers see which model wrote
what, two people grab the same item, and nobody knows whether a score reflects the output or the
reviewer. kappa-desk treats those as engineering problems: blind labels, leased work items, and
agreement statistics (the "kappa" in the name) as first-class data.

## What works today

Implemented in v0.1.0 (Milestone 1):

- Sign-in with cookie sessions, a CSRF header check, and lockout after five failed attempts.
- Projects with a draft, active, archived life cycle, per-project settings, and members with
  the roles owner, reviewer and adjudicator.
- A rubric builder (ordinal and nominal criteria, weights, keyboard reordering); publishing a
  project freezes its rubric.
- JSONL import of prompt/response items, strict or skip-invalid, with a per-line error report
  and an import history.
- An item browser with keyset pagination and filters, for owners, adjudicators and admins.
- An administrator API for user accounts (`/users`); it has no screen yet.

Planned, not implemented (see [docs/SPEC.md](docs/SPEC.md)):

- **Milestone 2:** the review loop: claiming items under a lease, concurrent-safe queue,
  keyboard-first scoring; plus the user administration screen, editing criterion wording after
  publishing, and a status filter on the project list.
- **Milestone 3:** agreement statistics, adjudication, export, the item detail page, and
  performance hardening.

So today a reviewer can sign in and see their projects, but cannot score anything yet.

## Architecture

```
browser ── React SPA (Vite dev server, proxies /api) ── FastAPI ── PostgreSQL 16
```

- **API** (`backend/app`): routers (HTTP and authorisation) call services (rules and
  transactions), which call repositories (SQL). Every request body is a strict Pydantic model;
  every error is one JSON envelope with a code, a message, per-field details and a request id.
- **Web** (`frontend/src`): a typed API client and TanStack Query hooks under `api/`, one folder
  per feature under `features/`, shared accessible components under `components/`.
- **Contract**: [docs/SPEC.md](docs/SPEC.md) sections 3.4 and 3.4.1, mirrored in
  `frontend/src/api/types.ts`. `docs/openapi.json` is generated from the API, `make check` fails
  when it is stale, and the frontend tests validate every mocked response against it, so the
  mock API used in tests cannot drift from the real one unnoticed.

More detail: [docs/backend.md](docs/backend.md), [docs/frontend.md](docs/frontend.md), and the
Milestone 1 review in [docs/reviews/m1-review.md](docs/reviews/m1-review.md).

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
make smoke     # sign in, create and publish a project, import and list items, through the web proxy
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
| `admin@kappa.test` | Administrator: sees every project |
| `olivia@kappa.test`, `omar@kappa.test` | Owners of the two seeded projects |
| `rita@kappa.test` and five more (`ravi`, `rosa`, `ruben`, `ren`, `ria`) | Reviewers |
| `adele@kappa.test` | Adjudicator |

The seed creates a draft project and an active one with 600 items.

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

Measured on the v0.1.0 commit with `make check` and `make fe-build` (2026-12-24):

| Check | Result |
|---|---|
| Backend tests (pytest, real PostgreSQL) | 411 passed, none skipped or expected to fail |
| Backend line coverage | 100% of 1,789 statements (the gate is 85%) |
| Frontend tests (Vitest, Testing Library, axe) | 168 passed in 23 files |
| Static checks | ruff, mypy `--strict`, ESLint with zero warnings, Prettier, `tsc` |
| Production bundle | 426 kB JavaScript, 132.5 kB gzip, one chunk; CSS 4.9 kB gzip |

The Milestone 1 journey was also walked by hand in a browser against the real API, on a stack
built from empty volumes: sign-in and lockout, creating a project, building and publishing a
rubric, strict and skip-invalid imports, browsing and filtering items, members, settings and
archiving, as owner, reviewer and administrator. Known open issues are listed in
[docs/reviews/m1-review.md](docs/reviews/m1-review.md).

## Repository layout

```
backend/    FastAPI application, Alembic migrations, tests
frontend/   React application, MSW mocks, tests
db/init/    first-start SQL (creates the test database and the citext extension)
docs/       SPEC.md (build spec), openapi.json (generated), backend.md, frontend.md,
            ADRs under decisions/, milestone reviews under reviews/
scripts/    smoke.sh
```

## Contributing

Branch naming, commit style and the definition of done are in [CONTRIBUTING.md](CONTRIBUTING.md).

## How this was built

Built by Adarsh Tiwari with AI coding assistance (Claude).

## License

[MIT](LICENSE)
