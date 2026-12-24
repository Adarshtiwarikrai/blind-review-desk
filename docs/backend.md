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
| Trimming on submit | rationales and the comment are trimmed first; limits and "required" apply to the trimmed text, and the trimmed text is stored. A draft is stored as typed |
| Submit validation (422 `details[].field`) | `scores.<criterion_id>.value` with "is required" or "must be a whole number from A to B"; `scores.<criterion_id>.rationale` with "is required" (blank counts as missing when the criterion requires one); `scores.<key>` with "no such criterion". One entry per problem, in rubric order, then unknown keys. The same field names are used by the draft |
| What is checked first, on every write | the body's shape (422), then the assignment and membership (404, 403), then whether the project is archived (409 `project_archived`), then the lease (409), then the content against the rubric (422). A well-formed body on an expired lease is 409, not 422 |
| Lease boundary | a lease is expired when `lease_expires_at < now`; at exactly `lease_expires_at` it is still valid |
| Any write after the lease passed | 409 `lease_expired` for draft, heartbeat, release and submit, whether or not another reviewer has reclaimed the slot yet. A heartbeat never revives a lease that has passed |
| Any write on a closed assignment | 409 `assignment_closed` (submitted or released). A second submit of the same assignment is therefore 409, and the first one's scores stand |
| Heartbeat | sets `lease_expires_at = now + lease_minutes` using the project's current `lease_minutes`; changes nothing else |
| After submit | the submitted scores stay readable in `draft.scores` of the assignment (rationales trimmed), `status` is `submitted`, `lease_expires_at` keeps its last value. `duration_seconds` is whole seconds from `claimed_at` to `submitted_at` |
| Archived project | read-only (SPEC 3.4.2): draft, heartbeat, release and submit answer 409 `project_archived`, so do `PATCH` of the project and of a criterion. Archiving ends the open claims like a lapsed lease (`expired`, slot back, draft kept and readable). Members can still be changed |
| Releasing, then claiming again | a released item stays behind every other item for the reviewer who released it (SPEC 3.5.1). When nothing else is left it is handed out again with `skipped_before: true`. An expired lease is not a skip |
| Claiming an item again after the lease ran out | the new assignment starts from the draft and comment of the expired one, with `draft_recovered: true`, when that draft was not blank. A released assignment's draft is not carried over |
| A reviewer removed from the project, or given another role | their open claim ends at once like a lapsed lease, and the slot is free for others |
| Lease time for the client | `lease_seconds_remaining`: whole seconds left on the API's clock, rounded down, 0 when the assignment is not `claimed` or the lease has passed |
| `GET .../queue/summary` | `{available_to_me, skipped_by_me, submitted_by_me, active_assignment_id}`. Read-only: it never expires a lease. It looks through lapsed leases instead (a claim whose lease has passed neither blocks its item nor counts as the caller's active assignment), so the numbers match what the next claim will do. `available_to_me` excludes the item the caller is holding and is 0 outside an active project; `skipped_by_me` is the part of it the caller released before |
| `GET .../assignments/mine` | `Page<{id, item: {id, external_id}, submitted_at}>`, submitted reviews only, newest first (`submitted_at DESC, id DESC`), `limit` 1..100 default 25. A malformed cursor is 400 `invalid_cursor`. No model label in this list, blind or not |
| Blind projects | `item.model_label` is `null` in every assignment response when `blind_model_labels` is true; the field is always present |
| `stats_version` | incremented by one on every submit (not on draft, heartbeat or release) |

New error codes: `project_not_active` (on claim), `claim_conflict`, `lease_expired`,
`assignment_closed`, `project_archived`.

Shapes, as returned (the frontend guard treats response schemas as closed, so there are no
extra fields):

```ts
interface Assignment { id: number; project_id: number;
  status: 'claimed' | 'submitted' | 'released' | 'expired';
  lease_expires_at: string; lease_seconds_remaining: number;
  claimed_at: string; submitted_at: string | null;
  skipped_before: boolean; draft_recovered: boolean;
  item: { id: number; external_id: string; prompt: string; response: string;
    model_label: string | null; metadata: Record<string, unknown> };
  criteria: Criterion[];
  draft: { scores: Record<string, { value: number | null; rationale: string }>; comment: string } }
interface QueueSummary { available_to_me: number; skipped_by_me: number; submitted_by_me: number;
  active_assignment_id: number | null }
interface ReviewSummary { id: number; item: { id: number; external_id: string }; submitted_at: string }
```

## The review queue

Code: `routers/assignments.py`, `routers/queue.py` -> `services/assignments.py`,
`services/queue.py`, `services/disagreement.py` -> `repos/assignments.py`, `repos/queue.py`.
The tables and indexes of section 3.3 were created in Milestone 1. The review of Milestone 2
added three small migrations: `0006` (`assignments.skipped_before`, `ix_assign_item_reviewer`),
`0007` (`assignments.draft_recovered`) and `0008` (`ix_assign_released`).

### Claim

`POST /projects/{pid}/assignments/claim` is one READ COMMITTED transaction
(`services/assignments.claim`):

1. **Reclaim.** Assignments of the project with `status = 'claimed' AND lease_expires_at < now`
   are locked in id order, set to `expired`, and each one's item gets its slot back. Found
   through `ix_assign_leases`.
2. **Idempotency.** If the caller already holds a claim in the project, return it.
3. **Pick.** One statement locks the best candidate with `FOR UPDATE OF i SKIP LOCKED`, takes a
   slot (`slots_taken + 1`) and inserts the assignment with
   `lease_expires_at = now + lease_minutes`. In the same statement the new assignment gets the
   draft of the caller's latest earlier assignment of that item, if that one is `expired` and
   its draft is not blank. The candidate scan:

   ```sql
   SELECT i.id FROM items i
   WHERE i.project_id = :project_id AND i.status = 'open'
     AND i.slots_taken < i.reviews_needed
     AND NOT EXISTS (SELECT 1 FROM assignments a
                     WHERE a.item_id = i.id AND a.reviewer_id = :reviewer_id
                       AND a.status IN ('claimed', 'submitted'))
     AND NOT EXISTS (SELECT 1 FROM assignments r          -- not skipped by the caller
                     WHERE r.item_id = i.id AND r.reviewer_id = :reviewer_id
                       AND r.status = 'released')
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
5. **Skipped items last.** If there is still no row, the pick runs a third time without the
   "not skipped by the caller" condition, and the assignment is marked `skipped_before`. So a
   skipped item is behind every other item for that reviewer, and is never the reason for a
   204 while it is the only work left.
6. The project row is read again: if it was archived meanwhile, the claim is rolled back and
   answered 409 `project_not_active`.
7. The answer is read and the transaction commits.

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
Limit  (cost=0.70..2.43 rows=1 width=22) (actual time=0.060..0.063 rows=1 loops=1)
  Buffers: shared hit=13
  ->  LockRows  (cost=0.70..27407.66 rows=15796 width=22) (actual time=0.058..0.061 rows=1 loops=1)
        Buffers: shared hit=13
        ->  Nested Loop Anti Join  (cost=0.70..27249.70 rows=15796 width=22) (actual time=0.053..0.056 rows=1 loops=1)
              Buffers: shared hit=12
              ->  Index Scan using ix_items_claimable on items i  (cost=0.41..21120.68 rows=15845 width=16) (actual time=0.045..0.048 rows=1 loops=1)
                    Index Cond: (project_id = '34'::smallint)
                    Filter: ((slots_taken < reviews_needed) AND (status = 'open'::item_status))
                    Buffers: shared hit=10
              ->  Index Scan using ix_assign_item_reviewer on assignments a  (cost=0.28..0.39 rows=1 width=14) (actual time=0.005..0.005 rows=0 loops=1)
                    Index Cond: ((item_id = i.id) AND (reviewer_id = '690'::smallint))
                    Filter: (status = ANY ('{claimed,submitted,released}'::assignment_status[]))
                    Buffers: shared hit=2
Planning:
  Buffers: shared hit=123
Planning Time: 0.769 ms
Execution Time: 0.121 ms
```

An Index Scan on `ix_items_claimable`, no Seq Scan, no sort (the index order is the queue
order), 0.12 ms, 13 buffers out of a 50,000-row table. The `Filter` line repeats the index
predicate because the rows are locked (`LockRows`): PostgreSQL re-checks the predicate on a
row that changed while it waited. It removes no rows. "Already reviewed or skipped by me" is
one probe of `ix_assign_item_reviewer` per candidate (the two `NOT EXISTS` of the query are
one anti join in the plan).

**What `s` costs, measured.** In the one-client run of the benchmark a single reviewer submits
605 reviews of items that need two, so every leading entry of the index is an item they have
already reviewed. The same plan then read 606 index entries before it found a row: 1.2 ms and
2,785 buffers, about 2 microseconds per skipped item. That is the worst case the statement
describes, and it ends when a second reviewer completes those items and they leave the index.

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
| A claim against the archiving of its project | archiving commits the status first and ends the open claims in a second transaction (it could not hold the project row and then lock assignments without breaking the lock order). A claim that read the project before the archive either sees the new status when it re-reads the project before committing and rolls back, or has already inserted its assignment, which the second transaction then ends. No claim outlives the archive |
| A claim against the removal of the claimer from the project | the removal ends the claim it can see. A claim inserted in the instant after that is left to its lease; the reviewer cannot work on it (404) |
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

- nominal criterion: the fraction of rater pairs that chose different values;
- ordinal criterion: the mean over rater pairs of the squared difference, each difference
  divided by `scale_max - scale_min` first;
- item: weighted mean over criteria (weights from the rubric), rounded half-up to 4 decimals
  and stored in `items.disagreement`;
- the item needs adjudication when the rounded value is greater than the project's
  `adjudication_threshold`, **or** when a nominal criterion has no strict majority;
- otherwise it is `resolved` and gets `final_scores` with `source = 'consensus'`: the majority
  value for nominal criteria, the lower median for ordinal ones.

It runs inside the submit that brings `submitted_count` to `reviews_needed`, under the item
row lock, over the scores read through `ix_scores_agreement`.

### Queue summary and history

The summary is four queries and writes nothing. Three are index lookups. The fourth,
`available_to_me`, counts the items a claim could hand the caller, and a count reads every row
it counts: about 17 ms on a project with 50,000 claimable items (measured alone, see
Benchmark), where the claim that takes one of them needs 0.1 ms. `skipped_by_me` starts from
the caller's released assignments (`ix_assign_released`), not from the items. The history is a keyset walk of
`ix_assign_history` (`reviewer_id, project_id, submitted_at DESC, id DESC`) with the cursor
`(submitted_at, id)`. Tests assert that the number of statements behind a claim, an assignment
read, a submit, the summary and a history page does not grow with the amount of data.

## Benchmark

`backend/scripts/bench.py` seeds a throw-away project with 50,000 items (2 reviews each, 4
criteria) and 32 reviewers with signed-in sessions, starts API servers of its own, lets HTTP
clients claim and submit in a loop with no think time, and reports:

- the plan and execution time of the claim's candidate scan;
- the latency of the claim requests as a client sees it (request sent to response read);
- what the database did, from PostgreSQL's own counters (`pg_stat_database`, per request):
  time executing SQL, time sitting idle inside an open transaction (waiting for the
  application), and how many transactions were committed and rolled back.

It fails if the plan does not use `ix_items_claimable`, checks afterwards that no item is
over-assigned and no (item, reviewer) pair repeats, and deletes everything it created.

```
docker compose run --rm api uv run python scripts/bench.py                                   # 8 servers, 32 clients, 150 claims each
docker compose run --rm api uv run python scripts/bench.py --servers 1 --clients 1 --claims 600
docker compose run --rm api uv run python scripts/bench.py --reads 2                         # two GET queue/summary per cycle
```

### Results

Measured on 2026-12-24 on the release code, on the development machine: an Apple silicon
laptop, Docker Desktop VM with 10 CPUs and 7.7 GiB, PostgreSQL 16.16 in a second container,
API servers, load generator and database all on that one machine. **The machine was not
idle.** Other work was running on it the whole day; the 1-minute load average at the end of
each run is in the table, and the runs are listed in the order they were taken.

| API processes | Clients | Claims | p50 | p95 | p99 | Database executing, per request | Idle in transaction, per request | Load average |
|---|---|---|---|---|---|---|---|---|
| 1 | 1 | 600 | 5.4 ms | 9.3 ms | 11.0 ms | 1.6 ms | 2.1 ms | 2.4 |
| 8 | 32 | 4,800 | 33.0 ms | 51.6 ms | 72.5 ms | 16.4 ms | 18.5 ms | 6.4 |
| 4 | 32 | 4,800 | 67.0 ms | 98.1 ms | 146.9 ms | 8.3 ms | 41.5 ms | 8.7 |
| 1 | 32 | 4,800 | 155.4 ms | 246.4 ms | 318.2 ms | 4.4 ms | 63.4 ms | 3.8 |
| 8 | 32 | 4,800 | 31.3 ms | 48.0 ms | 57.2 ms | 18.4 ms | 17.2 ms | 7.0 |
| 8 | 32 | 4,800 | 33.4 ms | 55.9 ms | 95.3 ms | 19.6 ms | 19.1 ms | 14.1 |
| 1 | 1 | 600 | 4.4 ms | 5.7 ms | 9.4 ms | 0.9 ms | 2.1 ms | 8.8 |

The candidate scan itself took 0.12 to 0.17 ms in the 32-reviewer runs.

Against the targets of the spec (Milestone 2, acceptance 5):

| Target | Result |
|---|---|
| The scan uses `ix_items_claimable` only and executes in <= 1 ms (32 reviewers) | **met** in every run: 0.12 to 0.17 ms |
| One process, one client: claim p95 <= 15 ms | **met**: 9.3 and 5.7 ms here, 3.4 and 3.9 ms in two earlier runs the same day |
| 8 processes, 32 clients, no think time: claim p95 <= 50 ms on an idle machine | **not demonstrated.** 48.0, 51.6 and 55.9 ms above; across the nine runs of this configuration taken that day on unchanged code, p95 ranged from 31.7 to 65.5 ms, at load averages between 5 and 17. An idle machine was not available, so the target is neither confirmed nor refuted. The builder's runs earlier (load average 3 to 9) gave 40.6 to 43.8 ms |

### Where the time goes

- **One claim costs about 5 ms, of which the database executes for about 1 ms.** The rest is
  Python: authentication, about a dozen statements each with ORM and Pydantic work around
  it, and serialising the answer. For about 2 ms per request the database holds a
  transaction open and waits for the application to send the next statement.
- **Under contention the application is the queue.** One process runs one request at a time,
  so with 32 clients and no think time latency is close to `clients / processes x service
  time`: halving the processes doubles it (p50 33, 67, 155 ms for 8, 4 and 1 processes), while
  the database's executing time per request *falls* (16, 8, 4 ms), because fewer requests
  reach it at once. With one process the database is executing for 3% of the request's
  time. The single-process development server of `docker-compose.yml` is that last row.
- **With 8 processes the database's share rises to about a third**, and most of that is not
  the query: 32 sessions on a 10-CPU virtual machine that also runs 8 Python processes and
  the load generator wait for a CPU and for each other's row locks, and PostgreSQL counts
  that waiting as executing. The scan is still 0.12 ms.
- 32 clients with no think time is far more pressure than 32 human reviewers produce: a
  person claims a few times a minute, not thirty times a second.
- These are numbers from one busy laptop. They are comparable with each other only loosely
  (the same code gave p95 48 and 56 ms twenty minutes apart) and with other machines not at
  all.

### What was tried, and what it changed

| Change | Measured | Kept |
|---|---|---|
| Queue summary: count the skipped items from the caller's released assignments (`ix_assign_released`), not by probing every available item | The summary's statements went from 46 ms to 17 ms on the 50,000-item project (measured alone, repeated 7 times). With two summary reads per cycle, 32 clients and 8 processes, the database's executing time per request went from 415 ms (one run) to 75 to 103 ms (three runs); claim p95 in that mixed run is too noisy to show it (179 ms before; 93, 134 and 186 ms after) | yes |
| End read-only requests with COMMIT instead of ROLLBACK (`get_db`) | Three configurations, two rounds, interleaved with the unchanged code. One client: p95 8.2 and 7.8 ms against 8.0 and 12.7. 8 processes: 59.7 and 66.1 ms against 49.1 and 65.5. No difference that exceeds the spread between two runs of the same code | **no** |
| The same, plus `pool_pre_ping` off | One client: p95 11.4 and 8.2 ms. 8 processes: 62.3 and 50.9 ms. Again inside the spread. The counters show what the ping is: one extra empty transaction per request (2.00 commits per request with it, 1.00 without) | **no**: it is what keeps the first request after a database restart from failing, and its cost could not be measured |
| Reading a claim's answer before the commit (the builder's change) | from about 50 ms to 41 to 44 ms p95 in the builder's runs; not re-measured, but the counters confirm what it was for: every claim and submit is one committed transaction and no rollback | yes |

The first two rows were the two things this section used to list as "known and not changed".
They were worth trying and they are not where the time is. What is left that would move the
single-claim number is fewer statements per request (session, membership and project in one
query); what would move the contended number is more processes, or less work per request in
Python. Neither is needed for a review desk, and both belong to the performance work of
Milestone 3.

**The queue summary is the expensive read.** `available_to_me` is a count, and a count reads
what it counts: 17 ms for 50,000 claimable items, against 0.1 ms for the claim. The web app
asks for it on the reviewer home, not in the review loop. If a project of that size made the
home page slow, the fix is to stop counting exactly (cap the count, or keep a counter per
project), which is a product decision.

Two things the builder's investigation found, still true:

- `uvicorn --workers N` does not spread keep-alive connections: all 32 clients were accepted
  by the same worker. The benchmark therefore starts N single-process servers and spreads the
  clients round-robin, as a load balancer does. A deployment needs the same: several
  processes behind a proxy that balances connections.
- psycopg forgets a connection's prepared statements on a ROLLBACK, which is why a request
  should not end in one after its work is committed.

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
