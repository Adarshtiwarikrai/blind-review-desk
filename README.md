# kappa-desk

> **Status: in development.** The scaffold (Milestone 0) is in place: the stack starts, the
> pipelines run, and the API contract is fixed. The product features land in Milestones 1 to 3
> (see [docs/SPEC.md](docs/SPEC.md)).

kappa-desk is a blind review desk where a team scores AI-generated outputs against a rubric, and
the system hands out work safely under concurrency, measures how much the reviewers agree, and
sends only the genuinely contested items to an adjudicator.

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
make smoke     # curl the health endpoint and the web app
make down      # stop (make reset also deletes the database volume)
```

`docker compose up --build` does the same in the foreground.

| Service | URL | Host port |
|---|---|---|
| Web app | http://localhost:5173 | 5173 |
| API | http://localhost:8000/api/v1/healthz | 8000 |
| PostgreSQL | `postgresql://kappa:kappa@localhost:54329/kappa` | 54329 |

If a port is taken, copy `.env.example` to `.env` and change `WEB_PORT`, `API_PORT` or `DB_PORT`.

## Development

```sh
make help          # list every target
make check         # lint, type-check and test both sides (what CI runs)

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

## Repository layout

```
backend/    FastAPI application, Alembic migrations, tests
frontend/   React application, MSW mocks, tests
db/init/    first-start SQL (creates the test database and the citext extension)
docs/       SPEC.md (build spec), openapi.json (generated), ADRs under decisions/
scripts/    smoke.sh
```

## Contributing

Branch naming, commit style and the definition of done are in [CONTRIBUTING.md](CONTRIBUTING.md).

## How this was built

Built by Adarsh Tiwari with AI coding assistance (Claude).

## License

[MIT](LICENSE)
