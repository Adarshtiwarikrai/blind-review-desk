# Backend notes

Owner: Track A. Status: scaffold only.

This file will document the claim algorithm and its `EXPLAIN (ANALYZE, BUFFERS)` output, the
complexity of the agreement statistics, and the benchmark results (docs/SPEC.md sections 3.5
and 7). What exists today:

## Layout

```
backend/app/
  main.py         application factory, request-id middleware
  config.py       settings from the environment, injectable clock (now)
  db.py           engine, session factory, get_db dependency
  errors.py       ApiError, the error envelope, exception handlers
  pagination.py   keyset cursor encode/decode, limit/cursor query parameters
  deps.py         current_user, require_project_role (stubs until Milestone 1)
  routers/        HTTP only
  services/       business rules and transactions
  repos/          SQL only
  stats/          pure Python, no database import
  models/         SQLAlchemy models (Base with a constraint naming convention)
  schemas/        Pydantic request and response models
```

## Conventions already in place

- **Errors**: raise `ApiError(status, code, message, details)` (or a constructor such as
  `ApiError.not_found()`); never build an error response by hand. Unhandled exceptions become
  500 `internal_error` with a `request_id` that is also logged.
- **Request id**: every response carries `X-Request-ID`; `request.state.request_id` holds it.
- **Pagination**: depend on `page_params`, return `Page[T]`, build cursors with `encode_cursor`
  and read them with `decode_cursor(cursor, size=n)` (400 `invalid_cursor` on bad input).
- **Clock**: read time through `Depends(now)` from `app.config`, so tests can override it.
- **Tests**: `client` and `db` fixtures run against `kappa_test` inside a transaction that is
  rolled back after each test.
- **Migrations**: number revisions by hand, for example
  `uv run alembic revision --rev-id 0002 -m "core schema"`.
