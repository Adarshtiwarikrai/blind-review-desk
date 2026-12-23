# Backend notes

Owner: Track A. Status: Milestone 1 (accounts, projects, rubrics, imports, items).

The API contract is [docs/SPEC.md](SPEC.md) section 3.4; the machine-readable version is
[docs/openapi.json](openapi.json) (`make openapi` regenerates it). This file documents what the
spec leaves open, how the code is organised, and why the non-obvious parts are the way they are.
Sections on the claim algorithm, agreement statistics and benchmark numbers are added by
Milestones 2 and 3, when that code exists.

## Layout

```
backend/app/
  main.py         application factory, request-id and body-size middleware
  config.py       settings from the environment, injectable clock (now)
  db.py           engine, session factory, get_db dependency
  errors.py       ApiError, the error envelope, exception handlers
  pagination.py   keyset cursor encode/decode, Page, Slice, cut_page
  security.py     argon2id password hashing, session tokens
  deps.py         CSRF check, current user, admin and project-role dependencies
  routers/        HTTP only: parse the request, call one service, shape the response
  services/       business rules and transactions (the only layer that commits)
  repos/          SQL only: no HTTP types, no business rules
  stats/          pure Python, no database import (Milestone 3)
  models/         SQLAlchemy models, one module per aggregate
  schemas/        Pydantic request and response models, one module per resource
  seed.py         deterministic demo data
```

A request flows `router -> service -> repo`. Routers never touch the session except to pass it
on; services own `commit()` and `rollback()`; repos only build and run statements.

## Running things

Everything runs in Docker through the Makefile.

| Command | What it does |
|---|---|
| `make be-lint` / `make be-typecheck` | `ruff check`, `ruff format --check`, `mypy --strict` on `app/` |
| `make be-test` | pytest against `kappa_test` with the coverage gates (85% `app/`, 100% `app/stats/`) |
| `make be-migrate` | `alembic upgrade head` on the development database |
| `make be-seed` | wipe and reseed the demo data (`python -m app.seed --reset`) |
| `make openapi` | regenerate `docs/openapi.json` |
| `make openapi-check` | fail when `docs/openapi.json` is stale (part of `make check` and of CI) |
| `make be-lock` | re-resolve `uv.lock` after editing `pyproject.toml`, rebuild the image |

Settings (environment variables, all optional): `DATABASE_URL`, `TEST_DATABASE_URL`,
`SESSION_TTL_DAYS` (7), `SESSION_COOKIE_SECURE` (false; set to true behind HTTPS),
`SEED_ON_START`, `SEED_PASSWORD`.

### Demo accounts

The seed creates these accounts, all with the password in `SEED_PASSWORD`
(default `kappa-desk-demo`, demo data only):

| Email | Role |
|---|---|
| `admin@kappa.test` | global admin |
| `olivia@kappa.test`, `omar@kappa.test` | owners (Omar only of the active project) |
| `rita@`, `ravi@`, `rosa@`, `ruben@`, `ren@`, `ria@kappa.test` | reviewers |
| `adele@kappa.test` | adjudicator |

Project 1 "Support reply tone" is a draft with no rubric. Project 2 "Summarisation quality" is
active, with a 4-criterion rubric (3 ordinal 1..5, 1 nominal with 3 labels) and 600 open items:
200 synthetic articles, each summarised by `atlas-2`, `birch-large` and `cedar-mini`. The seed
calls the same service functions as the API and draws every random choice from
`random.Random(42)`, so two runs produce identical rows and ids.

## Schema and migrations

The whole schema of section 3.3 lands in Milestone 1, in four revisions on top of the empty
baseline, so later milestones add no conflicting migrations:

| Revision | Tables |
|---|---|
| `0002_accounts` | `users`, `sessions` |
| `0003_projects` | `projects`, `project_members`, `criteria`, `audit_events` |
| `0004_items` | `import_batches`, `items` |
| `0005_review_loop` | `assignments`, `scores`, `final_scores`, `agreement_snapshots` |

- Value ranges from the spec are check constraints, not only API validation.
- Number revisions by hand: `uv run alembic revision --autogenerate --rev-id 0006 -m "..."`,
  then review the result. A downgrade must drop the enum types its tables used (dropping a
  table does not).
- Two tests guard every revision (`tests/unit/test_migrations.py`): the models must match the
  migrated schema exactly, and `downgrade base` followed by `upgrade head` must work on a
  database that holds rows and leave no enum type behind.
- One index is not in the spec: `ix_import_batches_project_id_id`, for the import history page.

## Authentication and sessions

- Passwords are argon2id (`argon2-cffi` defaults). A hash made with weaker parameters is
  upgraded on the next successful login.
- `POST /auth/login` locks the user row for the attempt, so concurrent guesses against one
  account are counted one by one. The fifth consecutive failure sets `locked_until` to now + 15
  minutes; until then every attempt, including the correct password, answers 429
  `account_locked`. A wrong password and an unknown email give the same 401
  `invalid_credentials`, and an unknown email costs one hash verification too, so neither the
  body nor the timing reveals which accounts exist.
- The cookie `kd_session` (`HttpOnly; SameSite=Lax; Path=/`) holds an opaque 32-byte URL-safe
  token; the database stores only its SHA-256. Expiry slides 7 days from the last use, but the
  row is rewritten (and the cookie renewed) at most every 5 minutes, so ordinary requests stay
  read-only.
- Every non-GET route requires `X-Requested-With: kappa-desk` (403 `csrf_header_missing`). The
  check runs before authentication and validation.
- A password reset by an admin deletes the user's sessions and lifts a lockout.

## Authorization

`require_project_role(*roles)` in `deps.py` guards every `/projects/{pid}/...` route through
`services/access.authorize`:

| Caller | Result |
|---|---|
| not signed in | 401 `unauthenticated` |
| not a member, not an admin | 404 `not_found`, identical to a project that does not exist |
| member whose role is allowed | passes |
| member with another role | 403 `forbidden` |
| admin | passes every GET; passes a write only where owners are allowed |

Aliases: `AnyMember`, `Owner`, `OwnerOrAdjudicator`. Resources addressed inside a project
(members, criteria, items) are always looked up by id *and* project id, so an id from another
project is 404 even for someone who belongs to both.

State changes re-read the project under a row lock before checking its status
(`repos/projects.lock`): publish, archive, settings, rubric replacement and membership changes
take it exclusively; an import takes it shared. This is what makes "publish freezes the rubric"
and "a project keeps at least one owner" hold under concurrency.

## Decisions where the contract was silent

These are the places where section 3.4 does not fix a detail. Each is the reading implemented;
changing one is a contract change for the principal.

| Topic | Implemented |
|---|---|
| Failed login | 401 `invalid_credentials` (not `unauthenticated`, which means "no session") |
| Created resources | `POST /users`, `/projects`, `/members`, `/imports` answer 201 |
| Duplicate project name | 409 `project_name_taken`; duplicate user email 409 `email_taken` |
| Publish without criteria | 409 `rubric_empty`; publish when not draft 409 `project_not_draft` |
| Archive when not active | 409 `project_not_active` |
| `reviews_per_item` after draft | 409 `project_not_draft`; resending the unchanged value is accepted |
| Admin removing own admin flag | 409 `cannot_demote_self` |
| PATCH with `null` or no fields | `null` means "leave unchanged"; a body with no fields is 422 |
| Unknown body fields | 422 on every request body (nothing is dropped silently) |
| Members and criteria lists | not paginated: `{"items": [...]}` with every row |
| `PUT /criteria` body | `{"criteria": [...]}`; `position` is 1..n in the order sent; ids are reassigned |
| Criteria errors | reported as `criteria.<index>.<field>`; duplicate keys on every duplicate |
| List order | users and items by id ascending; projects and imports newest first |
| Members order | by user id |
| Path ids | integers 1..2^63-1, anything else is 422 |

Response shapes that `frontend/src/api/types.ts` does not define yet:

```ts
interface Me extends User { memberships: { project_id: number; role: Role }[] }
interface Member { user_id: number; email: string; display_name: string; role: Role; added_at: string }
interface ImportReport { batch_id: number | null; total_lines: number; accepted: number; rejected: number;
  errors: { line: number; field: string; issue: string }[] }
interface ImportBatch { id: number; filename: string; total_lines: number; accepted: number; rejected: number;
  uploaded_by: { id: number; display_name: string }; created_at: string }
interface ItemSummary { id: number; external_id: string; model_label: string;
  status: 'open' | 'needs_adjudication' | 'resolved'; priority: number; reviews_needed: number;
  submitted_count: number; disagreement: number | null; prompt_preview: string; created_at: string }
interface ItemDetail extends Omit<ItemSummary, 'prompt_preview'> { prompt: string; response: string;
  metadata: Record<string, unknown>;
  reviews: { assignment_id: number; reviewer: { id: number; display_name: string }; submitted_at: string;
    duration_seconds: number | null; comment: string;
    scores: { criterion_id: number; value: number; rationale: string }[] }[];
  final_scores: { criterion_id: number; value: number; source: 'consensus' | 'adjudicated';
    adjudicator_id: number | null; note: string; decided_at: string }[] }
```

## Imports

`POST /projects/{pid}/imports?mode=strict|skip_invalid`, multipart field `file`.

- Lines are split on `\n` (a trailing `\r` and a UTF-8 BOM are tolerated). Blank lines are
  skipped and not counted, but reported line numbers are physical line numbers.
- Each line is validated strictly: a JSON object with exactly the documented fields, strings
  must be strings (no coercion), no NUL characters, `metadata` at most 2 KB as compact JSON.
  A duplicate `external_id` is an error on the later line, both within the file
  ("duplicate of line N") and against the project ("already exists in this project").
- `rejected` counts bad lines. `errors` lists at most 100 entries, one per problem, so a line
  with two problems appears twice; `field` is the empty string when the whole line is unusable.
- `strict` with any bad line answers **422 and stores nothing**. As the spec requires, the body
  is the report (`batch_id: null`, `accepted: 0`); it *also* carries the standard `error`
  envelope (`validation_failed`, details as `lines.<n>.<field>`, or `lines.<n>` for a whole
  line) so the generic client error
  path keeps working. `skip_invalid` stores the valid lines and answers 201, also when none
  were valid (the attempt is still recorded in the history).
- Limits: a file over 5 MB is 413 `file_too_large`, more than 5000 non-blank lines is 413
  `too_many_lines` (a request body over 6 MB never reaches the route and is 413
  `payload_too_large`); not UTF-8 is 400 `invalid_encoding`; no lines at all is 422. An archived project answers 409
  `project_archived`. Losing a race with another import of the same ids is 409
  `import_conflict` (nothing stored; retry).
- FastAPI parses a multipart body before it runs dependencies, that is, before authentication.
  `BodySizeLimitMiddleware` therefore refuses any request body over 6 MB up front (declared or
  streamed), so an anonymous caller cannot make the server spool a huge upload.
  The refused body is read off the socket and discarded (up to 64 MB) before the 413 is sent:
  answering while the client is still sending closes the connection under it, which a proxy in
  front of the API reports as its own 500.
- `reviews_needed` is copied from the project under a shared row lock, so it cannot change
  while the import runs.

## Pagination

Keyset only. A repo fetches `limit + 1` rows; `cut_page` drops the extra row and builds the
cursor from the last returned one, so there is no count query. Items are walked with
`WHERE project_id = :p AND id > :after ORDER BY id` on `ix_items_project_id`: a deep page costs
the same as the first, and rows imported during a walk (always with higher ids) can neither
repeat nor hide an existing row. The items list returns a 200-character `prompt_preview`
instead of the full texts (up to 20,000 characters each); the detail endpoint returns them.

No list endpoint issues a query per row: the project list reads roles in the same query and all
item counts in one grouped query; members, imports and item reviews are joined. Tests assert
that the query count of a page does not depend on its size.

`item_counts` is a grouped count over the project's items on every project read. It is exact
and index-assisted, and at the 50,000-item scale of the benchmarks it is the first thing to
replace with maintained counters if the project endpoints show up in a profile.

## Audit events

Written in the same transaction as the change they describe: `project.published`,
`project.archived`, `member.added`, `member.role_changed`, `member.removed`, `import.created`.
`entity`/`entity_id` name the affected row (`project`, `member` with the user id,
`import_batch`); `data` holds the details (roles, file name, counts). The read endpoint is part
of Milestone 3.

## Conventions

- **Errors**: raise `ApiError(status, code, message, details)` (or a constructor such as
  `ApiError.not_found()`); never build an error response by hand. Unhandled exceptions become
  500 `internal_error` with a `request_id` that is also logged.
- **Request id**: every response carries `X-Request-ID`; `request.state.request_id` holds it.
- **Clock**: read time through the `Clock` dependency (`Depends(now)`), and pass it into
  services, so tests move time instead of sleeping (lockout, session expiry, later leases).
- **Tests**: `tests/conftest.py` provides `db` (a session inside a transaction that is rolled
  back), `api` (signed-out client with the CSRF header), `as_user(user)` (signed-in client),
  `clock`, `queries` (statement counter) and factories for users, projects, criteria and items.
  API tests go through `TestClient` against the real `kappa_test` PostgreSQL.
