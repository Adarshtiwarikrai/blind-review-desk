# Milestone 2 review: the review loop

Reviewed and merged by the principal on 2026-12-24. Inputs: the two feature branches
(`feat/m2-review-queue-api`, `feat/m2-review-desk-ui`), the QA branch (`test/m2-integration`)
and its report (defects M2-D1 to M2-D12).

## Verdict

Both tracks are accepted and were merged unchanged (`--no-ff`, the builders' commits intact).
The three QA commits were cherry-picked on top (`-x`). Everything this review decided or fixed
is in separate commits after that, one branch per fix.

**Backend.** The claim is what the milestone stands on, and it holds:

- *No over-assignment.* The pick locks the item row (`FOR UPDATE OF i`) before `slots_taken`
  is incremented in the same statement, and the check constraint `slots_taken <=
  reviews_needed` is behind it.
- *No repeat.* The pick excludes items the caller has an assignment on; the partial unique
  indexes `uq_assign_one_active` and `uq_assign_item_reviewer` catch the one case a query
  cannot (the same reviewer claiming twice at the same instant), with one retry and then 409
  `claim_conflict`.
- *No false "nothing left".* The builder added a pass without `SKIP LOCKED` before answering
  204. That is a deviation from the spec's algorithm and a correct one: with `SKIP LOCKED`
  alone, the last claimable item can be invisible while another claimer holds its row. The
  pass waits for one row lock held by a transaction that never waits for a claimer in turn, so
  it is bounded and cannot deadlock. The spec now describes it.
- *No deadlock, no starvation.* Every writer locks assignment rows, then item rows, then the
  project row. Reclaiming lapsed leases locks them in id order and re-checks under READ
  COMMITTED, so a slot is never freed twice and a submit racing the reclaim of its own lease
  ends one way or the other.
- *Submit is idempotent by state*, not by key: the assignment row is locked first, the second
  submit finds it `submitted` and gets 409, the scores are stored once.
- *Disagreement* (`services/disagreement.py`) is pure, uses exact fractions and matches SPEC
  3.5.2; the text in `docs/backend.md` described a different formula (M2-D7, fixed in the doc).
- *Authorisation and blindness.* Every assignment route resolves the assignment through the
  caller (someone else's is 404). The model label is dropped in the service, not the router, so
  no response shape can leak it; QA walked every reviewer-visible endpoint.
- *No N+1.* Tests pin the number of statements behind claim, read, submit, summary and history.
- The performance commit (read the answer before the commit, so the request is one transaction
  ending in COMMIT) is right, and the reason given for it was confirmed by measurement here.

**Frontend.** Autosave, lease and shortcuts are each a small unit with no React inside or
around the timing (`draftSaver.ts`, `useLease.ts`, `useReviewShortcuts.ts`), tested with a fake
clock. Shortcuts are off while typing and while a dialog is open; focus has a defined place
after every action; the countdown is a `timer` that is not read out as it ticks, and the
2-minute warning is announced once. The data-loss paths were the weak part (D1, D3, D4 below);
the structure made them cheap to fix.

**Files outside each track's ownership.** Backend: `deps.py` (the `Reviewer` dependency),
`pagination.py` (time cursor), `routers/__init__.py`, `seed.py`, `scripts/bench.py`. Frontend:
`routes.tsx`, `components/lazyPage.tsx`, the project and rubric pages for the three small M2
items (status filter, wording edit, admin link). All needed by the work and consistent with
what was there. Accepted.

## How `main` stayed green (M2-D5)

M2-D5 was the blocker: each branch was green alone, and merging both made `make check` red,
because `frontend/src/test/contract.test.ts` deliberately fails once `docs/openapi.json` names
the review routes, and the backend branch regenerates that document. The order that never
leaves a red commit on the first-parent history of `main`:

1. Merge the **frontend** first. Its guard test passes against the Milestone 1 document.
2. A fix branch that makes the review tests ready for the documented routes (two tests answered
   a heartbeat in a shape the backend never gives) and turns the guard's exact list into an
   upper bound, so it passes with and without the routes in the document.
3. Merge the **backend**. The document now names the routes; the guard checks every mocked
   review answer against it, and passes.
4. A second fix branch tightens the guard again: the list of mocked routes the document does
   not name must be empty.
5. Cherry-pick the QA commits.

The full gate (`make check`, `make fe-build`) was run after steps 1, 3 and 5 and passed each
time.

## What the review changed, and why

| Change | Why |
|---|---|
| SPEC 3.4.2 written, review shapes moved into `frontend/src/api/types.ts` | The builders had to guess (13 "assumptions" in the frontend notes, "pending contract" types); the contract is now one text and one file |
| M2-D1 (major): a saved draft was gone after the lease lapsed | Decision 3 |
| M2-D2 (major): Skip handed the same item straight back | Decision 2 |
| M2-D3: a browser clock ahead by more than the lease set off a stream of heartbeats | Decision 4 |
| M2-D4: a removed reviewer saw "Offline, will retry" for ever | Decision 5 |
| M2-D5 (blocker): `main` red after merging both | Merge order above |
| M2-D6: rationale limit applied before trimming, comment stored untrimmed | Submit trims first, then measures and stores; drafts are stored as typed |
| M2-D7: `docs/backend.md` wrong about the `/mine` page size and the disagreement formula | Text corrected; the code was right |
| M2-D8: the review mock answered differently from the backend | Mock aligned (order of checks, trimming, `{}` draft, 404/403 after a membership change); the three `it.fails` are tests |
| M2-D9: seed item ids gave the model away (`id % 3`) | The seed shuffles its rows; a test checks ids and queue order against the model |
| M2-D10: wording in the workspace | An item skipped or submitted from another tab is told as that. Two points left open, see below |
| M2-D11: the claim latency target | Decision 7 |
| M2-D12: a removed reviewer's claim held its slot | Ended at once, with the archived rule (decision 6) |
| M1-D6: forms let through what the API refuses | Decimals, smallint range and the 50-criteria limit are checked in the forms |
| M1-D9: return path honoured for the next user | The path is remembered for the user whose session ended |
| M1-D11 and "work claimed before the archive" | Decision 6 |
| Workspace remounted when a review ends | Found while fixing D2: it was keyed by item alone, so the same item under a new assignment came up with dead buttons |

No expected failures are left: the strict `xfail` and `it.fails` markers QA wrote for D1, D2,
D3, D4, D6 and D8 are ordinary tests.

## Decisions

**1. The review contract (SPEC 3.4.2).** Written from the backend as built and the frontend's
assumptions, which agreed in all but two places. Order of checks on a review call: body shape
(422), assignment and membership (404, 403), project archived (409), lease (409), content
against the rubric (422). A draft may hold any subset of the criteria and is stored as typed.
The heartbeat answers the whole assignment.

**2. Skip means "someone else, or later" (M2-D2).** A released item stays behind every other
item for the reviewer who released it; other reviewers are offered it first in line. It is
deprioritised, not excluded: with exclusion, an item skipped once by each of a project's few
reviewers could never be finished, and a queue with work left would answer 204. No cool-down
either, which would only be exclusion with an expiry. When nothing else is left the item comes
back flagged `skipped_before`; the client says why, and skipping it again goes to the reviewer
home (which says that only skipped items are left) instead of handing it out a third time. An
expired lease is not a skip. Cost: one more index (`ix_assign_item_reviewer`), one more pass
of the pick that only runs when the first two found nothing; the claim is still one statement
per pass and one transaction, and the concurrency suite passes unchanged.

**3. A saved draft survives an expired lease (M2-D1), on both sides.** Server: the claim
statement copies the draft from the caller's latest earlier assignment of the item when that
one is `expired`, and marks the new assignment `draft_recovered`. A released assignment is not
a source, because skipping says it discards the draft. Client: the copy in local storage lives
until the review is submitted or skipped and records whether the API confirmed it; an
unconfirmed copy is restored with a notice and a way back to the saved draft, a confirmed one
only when the API holds nothing, and otherwise the API wins (it may be newer from another
browser). Either mechanism alone would have closed the defect; a reviewer's work is the one
thing in this product that cannot be recreated, so both are in.

**4. The API's clock decides (M2-D3).** Every assignment carries `lease_seconds_remaining`; the
client counts down from when the answer arrived and no longer compares `lease_expires_at` with
its own clock. Heartbeats the page starts itself are at least 5 s apart. The field costs
nothing to compute, and the alternative (estimating the clock offset in the client) is the
kind of cleverness that fails in a new way later.

**5. A final refusal is shown as one (M2-D4).** 404, 403 and 409 `project_archived` on any call
about an assignment stop saving and heartbeats, show the reason, disable Submit and Skip and
keep the form on the page so the text can be copied. No "Claim again", which could not work.

**6. Archived means read-only (M1-D11, and the open question on work in flight).** Settings
and criterion wording answer 409 `project_archived`, as imports did; so do draft, heartbeat,
release and submit. Archiving ends the claims open at that moment like a lapsed lease
(`expired`, slot back, draft readable). The builder had chosen the opposite for work in flight
("refusing would throw away a review in progress"), and it was a reasonable reading of a silent
spec. It is overruled for one reason: what is exported or reported from an archived project
must not change afterwards, and a review that lands after the archive changes it. The draft is
not thrown away; the reviewer is told why it cannot be submitted. Membership stays editable:
who may read an archived project is access control, not content. Ending the claims runs in a
second transaction, because archiving holds the project row and the queue locks the project
row last; a claim re-reads the project before it commits, and its insert waits for an archive
in progress, so no claim outlives the archive. Two threaded tests race this.

**7. The claim latency target (M2-D11).** See "Claim latency" below.

## Claim latency

The spec said "p95 <= 50 ms on the dev machine at 50,000 items and 32 clients". QA measured
it met with 8 API processes and missed with fewer (M2-D11), and the wording did not say which
was meant. Re-measured for this review, on the release code, with the load on the machine
noted (it was busy all day with other work; full table in `docs/backend.md`):

| Configuration | Claim p95 | Database executing, per request |
|---|---|---|
| 1 process, 1 client | 5.7 and 9.3 ms | 0.9 and 1.6 ms |
| 8 processes, 32 clients, no think time | 48.0, 51.6 and 55.9 ms | 16 to 20 ms |
| 4 processes, 32 clients | 98.1 ms | 8.3 ms |
| 1 process, 32 clients | 246.4 ms | 4.4 ms |

The candidate scan took 0.12 to 0.17 ms in every contended run. The database is not what
limits the claim; one Python process serving one request at a time is.

**Decision.** The target is restated as three, each with its configuration: the scan uses
`ix_items_claimable` and takes <= 1 ms (met); one process and one client, p95 <= 15 ms (met);
8 processes and 32 clients with no think time, p95 <= 50 ms *on an idle machine*. The last one
is recorded as **not demonstrated**: the same code gave p95 between 31.7 and 65.5 ms in nine
runs that day, depending on what else the machine was doing, and no idle machine was to be
had. It is not called met.

**What was tried.** The two cheap changes the builder had listed (ending read-only requests
with COMMIT instead of ROLLBACK, and turning `pool_pre_ping` off) were each measured against
the unchanged code in two interleaved rounds. Neither moved any number by more than two runs
of the same code differ, so neither was merged. The benchmark gained the database counters
that made this visible, and a `--reads` option; with reads in the cycle it showed that the
queue summary examined every available item to count the skipped ones, which was a
regression from this review's own D2 fix. That is fixed (46 ms to 17 ms for the summary on a
50,000-item project; migration `0008`).

## Left open, and why

- **Signing out does not release a claimed item** (M2-D10). The lease returns it. Releasing on
  sign-out would also release an item the same person holds in another browser.
- **Text limits count UTF-16 units in the form and code points in the API** (M2-D10). The form
  is the stricter one, so nothing is refused late; only text with many astral characters gets
  less room than the API would give.
- **A role change racing a claim.** A reviewer whose role is changed in the instant between
  the permission check and the insert of their claim keeps that claim until its lease ends
  (they cannot work on it: 403). The window is one request wide and heals itself; closing it
  would put a second lock on every claim.
- **The mock seed is not the backend seed** (60 items `sum-NNNN`, two reviews per item, against
  600 `summary-NNNN` and three). Documented; aligning it would rewrite a few hundred test
  expectations for no gain in what the tests prove.
- **One Python process serves one request at a time.** The measured limit of claim latency is
  the application, not the database; see above. Fewer statements per request (session,
  membership and project in one query) is the next step, and belongs to the performance work
  of Milestone 3.
- **Milestone 3 as planned:** agreement statistics, adjudication, export, the item detail
  page. Items that go to adjudication are routed and counted today, but nothing can be done
  with them yet.
- From Milestone 1, unchanged and harmless: lenient type coercion, duplicate JSON keys,
  case-sensitive project names, `HEAD /healthz` 405, a negative cursor returning the first page.
