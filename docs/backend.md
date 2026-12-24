# Backend notes

Owner: Track A. Status: Milestone 2 (Milestone 1 plus the review queue: claim, draft,
heartbeat, release, submit, disagreement and routing, queue summary, review history).

The API contract is [docs/SPEC.md](SPEC.md) section 3.4; the machine-readable version is
[docs/openapi.json](openapi.json) (`make openapi` regenerates it). This file documents what the
spec leaves open, how the code is organised, and why the non-obvious parts are the way they are.
The review queue, its claim algorithm and the measured numbers are in
[The review queue](#the-review-queue) and [Benchmark](#benchmark); agreement statistics are
added by Milestone 3.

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
backend/scripts/
  bench.py        claim latency at 50,000 items and 32 clients, plan of the candidate scan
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
| `make be-seed` | wipe and reseed the demo data (`python -m app.seed --reset`, about 7 s) |
| `docker compose exec api uv run python scripts/bench.py` | the claim benchmark (see [Benchmark](#benchmark)) |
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
active and blind, with a 4-criterion rubric (3 ordinal 1..5, 1 nominal with 3 labels) and 600
items needing 3 reviews each: 200 synthetic articles, each summarised by `atlas-2`,
`birch-large` and `cedar-mini`. The seed calls the same service functions as the API and draws
every random choice from `random.Random(42)`, so two runs produce identical rows and ids.

Since Milestone 2 the six reviewers have also submitted 1500 simulated reviews (250 each),
through the claim and submit services, spread over the 14 days before the seed ran. That
finishes 500 items (242 resolved by consensus, 258 waiting for adjudication) and leaves 100
untouched, so every reviewer has a history and a queue. What the data is built to contain:

- each reviewer has a bias and a noise level: Ravi is lenient (+0.4 on ordinal scores), Rosa
  strict (-0.4), and **Ria is deliberately noisy** (standard deviation 1.7 against 0.4 to 0.6
  for the others; she also picks a neighbouring verdict 60% of the time against 25 to 30%);
- the models differ in true quality (`atlas-2` > `birch-large` > `cedar-mini`);
- the nominal `verdict` is ambiguous on purpose: reviewers of one item agree on it for roughly
  half of the items and sometimes split three ways.

Three things changed in the seed for this, all visible to the frontend and the README:

- `reviews_per_item` of the seeded project is **3**, not the default 2. "About 1500 reviews"
  cannot fit in 600 items at 2 each, and a three-way split of a nominal criterion needs three
  raters.
- Item external ids are opaque and shuffled (`summary-0417`). They used to be
  `article-001-atlas-2`, which showed every reviewer of this blind project which model wrote
  the summary.
- `python -m app.seed --reviews N` submits N reviews instead of 1500 (0 leaves all 600 open).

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

### Milestone 2: the review queue

| Topic | Implemented |
|---|---|
| `POST .../assignments/claim` | 200 with the `Assignment`, 204 with no body when nothing is claimable by the caller. A caller who already holds a claim in the project gets that one back (200) |
| Claim in a draft or archived project | 409 `project_not_active` |
| Claim losing a unique-index race twice | 409 `claim_conflict` (after one retry, as the spec says) |
| Who may claim, read the summary and the history | project reviewers. Owner and adjudicator 403, non-member 404. An admin who is not a reviewer may GET the summary and the history but gets 403 on claim |
| `/assignments/{id}/*` for another reviewer's assignment | 404, the same as an id that does not exist. Also 404 once the assignee has left the project; 403 if they are still a member but no longer a reviewer |
| `GET /assignments/{id}` | readable by the assignee in every status (`claimed`, `submitted`, `released`, `expired`) and after the lease has passed, so a draft is never lost from view |
| `PUT /draft`, `POST /heartbeat`, `POST /submit` | 200 with the full `Assignment` |
| `POST /release` | 204, no body |
| Draft body | `{scores: {"<criterion_id>": {value: int or null, rationale: string}}, comment: string}`. Every part is optional (`{}` clears the draft); each PUT replaces the whole stored draft. `value` must be a JSON integer (not `"3"`, `3.0` or `true`) on the criterion's scale, or null. At most 50 scores, rationale 2000 characters, comment 4000 |
| Draft and the lease | saving a draft does **not** extend the lease; only the heartbeat does |
| Submit body | `{scores: {"<criterion_id>": {value: int, rationale: string}}, comment: string}`; `scores` is required, `comment` defaults to `""` |
| Submit validation (422 `details[].field`) | `scores.<criterion_id>.value` with "is required" or "must be a whole number from A to B"; `scores.<criterion_id>.rationale` with "is required" (blank counts as missing when the criterion requires one); `scores.<key>` with "no such criterion". One entry per problem, in rubric order, then unknown keys. The same field names are used by the draft |
| What is checked first on submit | the body's shape (422), then the assignment and its lease (404, 403, 409), then the content against the rubric (422). A well-formed body on an expired lease is 409, not 422 |
| Lease boundary | a lease is expired when `lease_expires_at < now`; at exactly `lease_expires_at` it is still valid |
| Any write after the lease passed | 409 `lease_expired` for draft, heartbeat, release and submit, whether or not another reviewer has reclaimed the slot yet. A heartbeat never revives a lease that has passed |
| Any write on a closed assignment | 409 `assignment_closed` (submitted or released). A second submit of the same assignment is therefore 409, and the first one's scores stand |
| Heartbeat | sets `lease_expires_at = now + lease_minutes` using the project's current `lease_minutes`; changes nothing else |
| After submit | the submitted scores stay readable in `draft.scores` of the assignment (rationales trimmed), `status` is `submitted`, `lease_expires_at` keeps its last value. `duration_seconds` is whole seconds from `claimed_at` to `submitted_at` |
| Work in progress when a project is archived | new claims are refused, but an assignment claimed before the archive can still be saved, released and submitted while its lease runs. The spec does not say; refusing would throw away a review in progress |
| Releasing, then claiming again | **the same reviewer can be handed the item they just released.** The spec's claim query excludes only items the caller has `claimed` or `submitted`. For a "Skip" button this means the skipped item comes straight back unless someone else takes it. Excluding released items is a one-line change to the query plus a migration for the index behind it, and is a product decision for the principal |
| `GET .../queue/summary` | `{available_to_me, submitted_by_me, active_assignment_id}`. Read-only: it never expires a lease. It looks through lapsed leases instead (a claim whose lease has passed neither blocks its item nor counts as the caller's active assignment), so the numbers match what the next claim will do. `available_to_me` excludes the item the caller is holding and is 0 outside an active project |
| `GET .../assignments/mine` | `Page<{id, item: {id, external_id}, submitted_at}>`, submitted reviews only, newest first (`submitted_at DESC, id DESC`), `limit` 1..100 default 50. A malformed cursor is 400 `invalid_cursor`. No model label in this list, blind or not |
| Blind projects | `item.model_label` is `null` in every assignment response when `blind_model_labels` is true; the field is always present |
| `stats_version` | incremented by one on every submit (not on draft, heartbeat or release) |

New error codes: `project_not_active` (on claim), `claim_conflict`, `lease_expired`,
`assignment_closed`.

Shapes, as returned (the frontend guard treats response schemas as closed, so there are no
extra fields):

```ts
interface Assignment { id: number; project_id: number;
  status: 'claimed' | 'submitted' | 'released' | 'expired';
  lease_expires_at: string; claimed_at: string; submitted_at: string | null;
  item: { id: number; external_id: string; prompt: string; response: string;
    model_label: string | null; metadata: Record<string, unknown> };
  criteria: Criterion[];
  draft: { scores: Record<string, { value: number | null; rationale: string }>; comment: string } }
interface QueueSummary { available_to_me: number; submitted_by_me: number;
  active_assignment_id: number | null }
interface ReviewSummary { id: number; item: { id: number; external_id: string }; submitted_at: string }
```

## The review queue

Code: `routers/assignments.py`, `routers/queue.py` -> `services/assignments.py`,
`services/queue.py`, `services/disagreement.py` -> `repos/assignments.py`, `repos/queue.py`.
No migration was needed: the tables and indexes of section 3.3 were created in Milestone 1.

### Claim

`POST /projects/{pid}/assignments/claim` is one READ COMMITTED transaction
(`services/assignments.claim`):

1. **Reclaim.** Assignments of the project with `status = 'claimed' AND lease_expires_at < now`
   are locked in id order, set to `expired`, and each one's item gets its slot back. Found
   through `ix_assign_leases`.
2. **Idempotency.** If the caller already holds a claim in the project, return it.
3. **Pick.** One statement locks the best candidate with `FOR UPDATE OF i SKIP LOCKED`, takes a
   slot (`slots_taken + 1`) and inserts the assignment with
   `lease_expires_at = now + lease_minutes`:

   ```sql
   SELECT i.id FROM items i
   WHERE i.project_id = :project_id AND i.status = 'open'
     AND i.slots_taken < i.reviews_needed
     AND NOT EXISTS (SELECT 1 FROM assignments a
                     WHERE a.item_id = i.id AND a.reviewer_id = :reviewer_id
                       AND a.status IN ('claimed', 'submitted'))
   ORDER BY i.priority DESC, i.id
   LIMIT 1
   FOR UPDATE OF i SKIP LOCKED
   ```
4. **No row.** Before answering 204 the pick runs once more *without* `SKIP LOCKED`. This is an
   addition to the spec's algorithm. `SKIP LOCKED` alone can answer "nothing to claim" while
   the last claimable item is merely locked by another claimer who is about to leave a slot
   free; a reviewer would be told the queue is empty when it is not, and the acceptance test
   (everyone loops until 204) would stop early with reviews missing. The second pick waits for
   that lock and re-checks the row. It only runs when the fast pick finds nothing, so it costs
   nothing while there is work, and it cannot deadlock: a claimer holds at most one item lock
   and waits for at most one.
5. The answer is read and the transaction commits.

The unique indexes `uq_assign_one_active` and `uq_assign_item_reviewer` are the last line of
defence. They can only fire when the same reviewer claims twice at the same instant; the
transaction is rolled back and retried once (step 2 then finds the other request's claim),
and a second failure is 409 `claim_conflict`.

The status values in these statements are SQL literals, not bind parameters. A partial index
is only usable when the planner can prove the query implies the index predicate, and it cannot
prove that from `status = $1` once a prepared statement runs with a generic plan.

**Performance statement.** The scan uses `ix_items_claimable`, a partial index that contains
only claimable rows, so cost is O(log n + s) where s is the number of leading rows skipped
because they are locked or already reviewed by the caller. s is bounded by (concurrent
claimers + items the caller reviewed that still have open slots), not by table size.

`EXPLAIN (ANALYZE, BUFFERS)` of the pick, printed by `scripts/bench.py` on PostgreSQL 16.16
with 50,000 items in the project, after 32 reviewers had submitted about 5,000 reviews
(statistics refreshed with `ANALYZE` first, as autovacuum keeps them on a live database):

```
Limit  (cost=0.70..1.99 rows=1 width=22) (actual time=0.074..0.075 rows=1 loops=1)
  Buffers: shared hit=33
  ->  LockRows  (cost=0.70..20157.06 rows=15615 width=22) (actual time=0.074..0.074 rows=1 loops=1)
        Buffers: shared hit=33
        ->  Nested Loop Anti Join  (cost=0.70..20000.91 rows=15615 width=22) (actual time=0.070..0.070 rows=1 loops=1)
              Buffers: shared hit=32
              ->  Index Scan using ix_items_claimable on items i  (cost=0.41..13815.22 rows=15663 width=16) (actual time=0.052..0.052 rows=1 loops=1)
                    Index Cond: (project_id = '21'::smallint)
                    Filter: ((slots_taken < reviews_needed) AND (status = 'open'::item_status))
                    Buffers: shared hit=30
              ->  Index Scan using uq_assign_item_reviewer on assignments a  (cost=0.28..0.39 rows=1 width=14) (actual time=0.016..0.016 rows=0 loops=1)
                    Index Cond: ((item_id = i.id) AND (reviewer_id = '527'::smallint))
                    Filter: (status = ANY ('{claimed,submitted}'::assignment_status[]))
                    Buffers: shared hit=2
Planning:
  Buffers: shared hit=137
Planning Time: 0.708 ms
Execution Time: 0.101 ms
```

An Index Scan on `ix_items_claimable`, no Seq Scan, no sort (the index order is the queue
order), 0.1 ms, 33 buffers out of a 50,000-row table. The `Filter` line repeats the index
predicate because the rows are locked (`LockRows`): PostgreSQL re-checks the predicate on a
row that changed while it waited. It removes no rows. The "already reviewed by me" check is
one probe of `uq_assign_item_reviewer` per candidate.

One caveat found while measuring: straight after a bulk import, before the first `ANALYZE`,
the planner believes `assignments` is empty and reads the caller's assignments once into
memory instead of probing per candidate. That plan also starts from the Index Scan on
`ix_items_claimable` and measured 0.16 ms here; it corrects itself at the next autovacuum.

### Lock order and races

Every writer takes row locks in the same order: **assignment rows, then item rows, then the
project row**. Nothing takes them in another order, so no cycle of waiters can form.

| Race | Outcome |
|---|---|
| Two reviewers claim at once | `SKIP LOCKED` gives them different rows. If they take the two slots of one item one after the other, the second sees the first's committed `slots_taken` |
| One reviewer claims from several tabs at once | one insert wins, the others hit `uq_assign_one_active`, retry and return the same assignment |
| The same review submitted twice at once | the assignment row is locked first; the second submit waits, re-reads the row, finds `submitted` and gets 409 `assignment_closed`. Scores are stored once |
| Submit (or heartbeat, draft, release) against the reclaim of the same lease | both lock the assignment row first. If the holder wins, the row is no longer `claimed` when the reclaim re-checks it, so the slot is not freed. If the reclaim wins, the holder finds `expired` and gets 409 `lease_expired`. The item never has two live claims and a slot is never freed for a review that was accepted |
| Two claimers reclaim the same lapsed leases | lapsed rows are locked in id order; the second waits, re-checks, finds them `expired` and frees nothing. A slot is never freed twice |
| Two reviewers submit the last two reviews of an item | the item row lock makes `submitted_count` count one by one; the one that reaches `reviews_needed` computes the disagreement over all stored scores and routes the item |
| Heartbeat after the lease passed | 409 `lease_expired`, even if nobody has reclaimed the slot yet: it could be handed to someone else at any moment |

`tests/api/test_queue_concurrency.py` runs these with real threads on real PostgreSQL through a
connection pool, committing like production. It asserts outcomes that must hold however the
threads interleave, never timing; where two requests need different ideas of "now" (a lease
that has passed for one and not for the other) the clock is injected per request. The
acceptance test is in there: 20 reviewers claim and submit over 50 items needing 2 reviews
until every one of them gets 204, and then there are exactly 100 submitted assignments, 2 per
item, no (item, reviewer) pair twice and no 5xx. Each test was checked to fail when the
mechanism it covers is removed.

### Disagreement and routing

`services/disagreement.py` is pure (no database import) and computes with exact fractions,
so the comparison with the threshold has no floating-point edge:

- nominal criterion: `1 - (largest group / raters)`;
- ordinal criterion: mean absolute pairwise difference divided by `scale_max - scale_min`;
- item: weighted mean over criteria (weights from the rubric), rounded half-up to 4 decimals
  and stored in `items.disagreement`;
- the item needs adjudication when the rounded value is greater than the project's
  `adjudication_threshold`, **or** when a nominal criterion has no strict majority;
- otherwise it is `resolved` and gets `final_scores` with `source = 'consensus'`: the majority
  value for nominal criteria, the lower median for ordinal ones.

It runs inside the submit that brings `submitted_count` to `reviews_needed`, under the item
row lock, over the scores read through `ix_scores_agreement`.

### Queue summary and history

The summary is three index-backed queries and writes nothing. The history is a keyset walk of
`ix_assign_history` (`reviewer_id, project_id, submitted_at DESC, id DESC`) with the cursor
`(submitted_at, id)`. Tests assert that the number of statements behind a claim, an assignment
read, a submit, the summary and a history page does not grow with the amount of data.

## Benchmark

`backend/scripts/bench.py` seeds a throw-away project with 50,000 items (2 reviews each, 4
criteria) and 32 reviewers with signed-in sessions, starts API servers of its own, lets 32
HTTP clients claim and submit in a loop with no think time, and reports the latency of the
claim requests (request sent to response read; submits are not timed). It prints the plan
above, fails if the plan does not use `ix_items_claimable`, checks afterwards that no item is
over-assigned and no (item, reviewer) pair repeats, and deletes everything it created.

```
docker compose exec api uv run python scripts/bench.py             # 8 servers, 32 clients, 150 claims each
docker compose exec api uv run python scripts/bench.py --servers 4
```

Measured on the development machine (Apple silicon laptop, Docker Desktop VM with 10 CPUs and
7.7 GiB, PostgreSQL 16.16 in a second container, everything on the one machine including the
load generator; another agent's builds were running on the same machine for part of the time,
load average 3 to 9). 4,800 claims per run:

| API processes | Clients | p50 | p95 | p99 | Target p95 <= 50 ms |
|---|---|---|---|---|---|
| 8 | 32 | 29.0 ms | 43.8 ms | 53.8 ms | met |
| 8 | 32 (second run) | 28.1 ms | 42.4 ms | 51.2 ms | met |
| 8 | 32 (third run) | 26.6 ms | 40.6 ms | 50.0 ms | met |
| 4 | 32 | 55.0 ms | 76.6 ms | 89.0 ms | **missed** |
| 1 | 32 | 142.3 ms | 246.7 ms | 349.8 ms | **missed** |
| 1 | 1 | 4.5 ms | 7.0 ms | 10.7 ms | met |

Read these with care:

- **The target is met only with 8 API processes on this machine, and not by a wide margin.**
  With 4 it is missed, and the single-process development server of `docker-compose.yml`
  misses it by a factor of five.
- **The database is not what limits it.** The pick takes 0.1 ms. During a run the database
  sessions were almost always idle, waiting for the application; lock waits averaged under one
  session. The time goes to Python: a claim is about a dozen statements, each a round trip
  with ORM and Pydantic work in between, and one process runs one of them at a time (the
  GIL). With 32 clients and no think time, latency is close to
  `clients / processes x service time`. One client alone sees 4.5 ms.
- 32 clients with no think time is far more pressure than 32 human reviewers produce: a person
  claims a few times a minute, not thirty times a second.
- The numbers are from one laptop under varying load and are only comparable with numbers
  taken the same way on the same machine.

Two things the investigation changed:

- `uvicorn --workers N` did not spread the load. The clients keep their connections open, and
  all 32 were accepted by the same worker process (one worker at 135% CPU, seven idle), so the
  first measurements were of a single process whatever N was: p95 284 ms with 4 workers,
  160 ms with 16. The benchmark now starts N single-process servers and spreads the clients
  round-robin, as a load balancer does. A deployment needs the same: several processes behind
  a proxy that balances connections.
- Claim and heartbeat used to commit and then read their answer, which opened a second
  transaction that ended in ROLLBACK when the session closed. psycopg forgets a connection's
  prepared statements on every ROLLBACK, so every statement was parsed and planned again.
  Reading the answer before the commit took p95 with 8 processes from about 50 ms (47.8 and
  53.3 ms in two runs) to the 41 to 44 ms in the table. A test pins one committed transaction
  per claim, heartbeat and submit.

Known and not changed here, because it is Milestone 1 code shared by every endpoint: each GET
still ends in a ROLLBACK (`get_db` closes the session), so in a mixed workload the prepared
statements of a connection are still dropped often, and `pool_pre_ping` adds a round trip to
every request. Ending read-only requests with COMMIT, and fetching the session, membership
and project in one query, are the next things to try if claim latency matters more.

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

The reviewer's history (`/assignments/mine`) is the one list not ordered by id: it walks
`ix_assign_history` newest first with a `(submitted_at, id)` cursor
(`encode_time_cursor`/`decode_time_cursor`). A cursor whose timestamp has no time zone is
refused rather than compared in the server's zone.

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
  `tests/api/reviewing.py` has the helpers for claiming and scoring.
  `tests/api/test_queue_concurrency.py` is the exception to the rolled-back transaction: it
  commits through a pool from real threads and deletes what it created.
