# 0001. Stack: FastAPI and PostgreSQL behind a typed React client

- Status: accepted
- Date: 2026-12-24
- Deciders: principal

## Context

kappa-desk has three hard parts: handing out review work safely when many reviewers claim at once,
computing agreement statistics (Krippendorff's alpha, Cohen's kappa) that can be trusted, and a
keyboard-first, accessible review UI. The stack has to make each of these easy to get right and
easy to test, run from a single `docker compose up`, and need no paid service or network access at
runtime.

## Decision

- **PostgreSQL 16** is the only datastore. Claiming relies on row locks with `FOR UPDATE SKIP
  LOCKED` and on partial unique indexes as the last line of defence; both are PostgreSQL features,
  so tests run against real PostgreSQL and never against SQLite or a mocked database.
- **Python 3.12 + FastAPI**, SQLAlchemy 2 (sync, psycopg 3), Alembic, Pydantic v2. The statistics
  are numeric code that is clearest and most testable in Python, and can be checked against the
  reference `krippendorff` package. The sync stack is deliberate: the workload is short
  transactions, and sync code keeps transaction boundaries explicit and the concurrency tests
  (real threads) simple.
- **Strict layering**: `routers` (HTTP only) -> `services` (business rules, transactions) ->
  `repos` (SQL only); `stats/` is pure Python and never imports the database.
- **React 18 + TypeScript (strict) + Vite**, React Router 6, TanStack Query 5, react-hook-form with
  zod, CSS Modules over design tokens. No UI kit and no chart library: the components and the SVG
  charts are small, and writing them by hand keeps accessibility under our control.
- **The API contract is written down first** (docs/SPEC.md section 3.4, mirrored in
  `frontend/src/api/types.ts`). The frontend develops against MSW mock handlers that enforce the
  same validation rules and error codes, so the two tracks never wait on each other.
- **Opaque server-side sessions** in an `HttpOnly; SameSite=Lax` cookie plus a required custom
  request header for state-changing requests, rather than JWTs: sessions can be revoked, and
  nothing sensitive is readable from JavaScript.
- **Everything runs in Docker** (`uv` for Python, `npm` inside `node:22-alpine`), so the host needs
  nothing but Docker and make.

## Consequences

- One language per side means the contract has to be kept in sync by hand; `docs/openapi.json` is
  generated from the API and committed so drift is visible in review.
- Sync SQLAlchemy caps throughput per worker; acceptable for a review tool, and the benchmark
  targets in the spec (claim p95 <= 50 ms at 50,000 items, 32 clients) are the check.
- Hand-written charts and components cost more upfront than a library would.
- Tests need a running PostgreSQL, which `docker compose` and the CI service container provide.
