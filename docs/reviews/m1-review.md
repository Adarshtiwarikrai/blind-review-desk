# Milestone 1 review: accounts, projects, rubrics, imports

Reviewed and merged by the principal on 2026-12-24. Inputs: the two feature branches
(`feat/m1-accounts-projects-rubrics-api`, `feat/m1-accounts-projects-rubrics-ui`), the QA branch
(`test/m1-integration`) and its report (defects D1 to D11).

## Verdict

Both tracks are accepted. They were merged unchanged (`--no-ff`, builders' commits intact), the
three QA commits were cherry-picked on top, and everything this review changed is in separate
commits after that.

**Backend.** Routers, services and repositories are cleanly separated; every route gets its
caller and project role through a dependency, so there is no route where authorisation was
forgotten; login takes a row lock, so lockout counting is safe under concurrent attempts;
pagination is keyset on the primary key; errors all use one envelope. 100% line coverage against
a real PostgreSQL, mypy strict.

**Frontend.** Typed API layer, server state in TanStack Query, forms validated with zod before a
request and again from the server's `details`, loading/empty/error states on every page, and
keyboard and screen-reader behaviour that is tested, not assumed (focus management in dialogs,
reorder announcements, axe checks per page).

**Files Track B edited outside its ownership** (`styles/tokens.css`, `styles/global.css`,
`App.tsx`, `test/setup.ts`, `api/errors.ts`, `api/client.test.ts`, `api/queryClient.ts`,
`api/hooks/list.ts`): all inside `frontend/`, all needed by the feature work, none contradicts
the scaffold. Accepted, with one exception: `api/hooks/list.ts` made the hooks accept either a
bare array or `{items}` because the contract did not say which. It hid the difference between
mock and backend instead of settling it, and was removed once the contract was settled.

## What the review changed, and why

| Change | Why |
|---|---|
| Contract settled in SPEC 3.4.1 and `frontend/src/api/types.ts` | The two tracks had read the open points differently; see the decisions below |
| D2 (major): NUL in any text input answered 500 | See "D2" below |
| D1: cursor outside bigint answered 500 | Now 400 `invalid_cursor` |
| D3: whole-line import errors showed a field called `line` | `field` is `""` for a whole-line error; the UI shows "Whole line" |
| D4: an empty file was refused with "Some fields are invalid." | The form shows the reason from `details`, and words the transport 413 as the file limit |
| D5: mock API differed from the backend in 7+ places | Mock aligned, and a guard added; see "D5" below |
| D7: blank page when the mock service worker cannot register | A page that says what happened and what to do |
| D8: error toasts never left and could cover controls | See "D8" below |
| D10: upload over ~6 MB through the dev proxy answered 500 | The size-limit middleware drains the body (up to 64 MiB) before answering 413 |
| `make openapi-check`, part of `make check` and CI | `docs/openapi.json` was hand-regenerated and could go stale; the frontend guard now depends on it |
| OpenAPI: 400 declared on every JSON-body route; report-less 422 declared on import | Found by the D5 guard: the document, not the mock, was wrong |
| Scale label limit raised from 40 to 80 characters | The two tracks disagreed; 80 matches the other one-line text limits |
| Frontend test timeout 5 s to 20 s | The suite timed out on a loaded machine (3 runs of 4), and passed when it was idle |

### D2: how it was fixed

PostgreSQL cannot store U+0000 in `text`, so a NUL that reached a query raised a `DataError`
and the client got a 500. Patching the fields QA happened to find would have left the next one
open, so the fix is structural, in three layers:

1. `RequestModel`, the base of every request body, rejects NUL in **any** field, at any depth
   (nested models, lists, dict keys and values such as import `metadata`), with a wildcard
   validator. A new schema is covered without anyone remembering to opt in.
2. Text query parameters use a `SafeText` type. Login is the one deliberate exception: a NUL in
   the email is answered like any wrong credential (401, same timing), not 422.
3. A `DataError` handler turns anything that still gets through into 422, and logs it, because
   it means layers 1 and 2 have a hole.

The test (`backend/tests/api/test_nul_input.py`) is driven by the OpenAPI document: it poisons
every string leaf of every JSON body and every text query parameter, and fails if an operation
exists that it has no example body for. A new endpoint cannot be added without being swept.

### D5: how drift is prevented

Aligning the handlers fixes today's differences only. Every mocked response of every frontend
test is now validated against `docs/openapi.json` (ajv, response schemas treated as closed), and
a violation fails the test that received the answer. `docs/openapi.json` is in turn checked
against the application by `make check`. A test also fails when an endpoint exists that is
neither mocked nor listed as "no screen yet".

### D8: the accessible fix

Auto-dismissing errors would have been the easy fix and the wrong one: a message that leaves on
a timer cannot be read by everyone (WCAG 2.2.1). Errors still stay until dismissed. Instead
Escape dismisses the newest toast from anywhere (a dialog keeps Escape for itself), the page
reserves room under its content while toasts show so nothing under one is out of reach
(WCAG 2.4.11), duplicates collapse and at most three are shown.

## Contract decisions

| Question | Decision |
|---|---|
| Unpaginated lists (members, criteria) | Always `{"items": [...]}`, never a bare array, so a list can gain pagination without a breaking change |
| `PUT /criteria` body | `{"criteria": [...]}`; 422 paths are `criteria.<index>.<field>` |
| Unknown fields, nulls, bad JSON | Unknown field: 422. `null` in a PATCH: unchanged. Unparseable body: 400 `malformed_request` |
| Create status | 201 for every create |
| Import line numbers | Physical line numbers; blank lines are skipped and not counted; a UTF-8 BOM is tolerated |
| Whole-line import error | `field: ""` in the report, `lines.<n>` in the envelope |
| Strict import with invalid lines | 422 carrying the report **and** the standard `error` envelope |
| Upload with no file or no lines | 422 without a report, reason in `details` under `file` |
| Too large | 413 `file_too_large` (bytes) or `too_many_lines`; `payload_too_large` only from the transport cap |
| NUL in text | 422 everywhere, except login (401) and a cursor (400 `invalid_cursor`) |
| Shapes | `ImportBatch.uploaded_by`, `ItemSummary.prompt_preview` and the rest are spelled out in 3.4.1 and `types.ts` |

## Carried forward

**Scope gaps.** Four screens whose endpoints exist were not built in Track B. None is on the
Milestone 1 acceptance journey, and each fits a later milestone better than a rushed version
here; SPEC.md assigns them:

| Screen | Goes to |
|---|---|
| Edit a criterion's title and description after publishing | Milestone 2, Track B |
| User administration (`/users`) | Milestone 2, Track B |
| Status filter on the project list | Milestone 2, Track B |
| Item detail page | Milestone 3, Track B (it shows reviews and final scores, which do not exist before then) |

**Bundle size.** The app is one JavaScript chunk of about 134 kB gzip, under the 180 kB target.
Route-level code splitting is already a Milestone 3 item; splitting now would add loading states
to maintain for no measurable gain. Revisit when Milestone 2 adds the review screens.

**Nits left open, and why.**

- D6, client validation looser than the server's (threshold and weight decimals, 50 criteria,
  smallint range): the server rejects these and the message lands on the right field; only the
  wording is pydantic's. Fix with the Milestone 2 form work.
- D9, return path honoured for a different user after re-login: no data leaks (the API
  refuses), and the user sees an explained "not available" page. Milestone 2.
- D11: an archived project still accepts settings and member changes. This one needs a product
  decision (archived = read-only?), not a patch; first item for the Milestone 2 spec pass. The
  rest (lenient type coercion, duplicate JSON keys, case-sensitive project names, `HEAD
  /healthz` 405, a negative cursor returning the first page) are harmless and stay as they are.
- `add_member` does not lock the project row, so adding a member can race with archiving.
  Harmless until D11 is decided.
- Multipart bodies are parsed before authentication; the 5 MB transport cap bounds the cost.
- The mock seed has 60 items, the real seed 600. Not a contract matter.
- The project list says "projects you belong to" to an administrator, who sees all of them.
  Wording; goes with the `/users` screen.

## How it was verified

`make check` and `make fe-build` after each merge step (once after the three cherry-picks
together) and on the release commit. The Milestone 1 journey was then walked by hand in a real
browser against the real API (`VITE_API_MOCK=0`), on a stack built from empty volumes, as owner,
reviewer and administrator; README.md lists what was covered and the measured numbers.
