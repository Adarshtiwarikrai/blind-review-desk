# Frontend notes

Owner: Track B. Status: milestone 2 (the review loop: reviewer home, keyboard-first workspace,
review history; plus user administration, criterion wording and the project status filter).

## Layout

```
frontend/src/
  main.tsx  App.tsx  routes.tsx
  api/         client.ts (fetch wrapper), errors.ts (ApiError), types.ts (the contract),
               queryClient.ts, hooks/ (one file per resource)
  mocks/       browser.ts, server.ts, handlers/, fixtures/ (in-memory database)
  components/  shared, feature-agnostic UI
  features/    auth, projects (with items/), members, rubric, imports, review, users
  styles/      tokens.css (design tokens), global.css
  test/        setup.ts, utils.tsx
```

## Routes

| Path                     | Page             | Who                                      |
| ------------------------ | ---------------- | ---------------------------------------- |
| `/login`                 | Sign in          | signed-out users                         |
| `/projects`              | Project list, `?status=` filter | any signed-in user        |
| `/users`                 | User administration, `?q=` search | admins                  |
| `/projects/:id`          | Overview         | project members, admins                  |
| `/projects/:id/review`   | Reviewer home: queue summary, history | reviewers of the project |
| `/projects/:id/review/work` | Review workspace (own chunk) | reviewers, project active |
| `/projects/:id/review/history/:assignmentId` | One submitted review, read-only | the reviewer who wrote it |
| `/projects/:id/rubric`   | Rubric           | editor for owners of a draft, else read-only; owners can still edit a criterion's wording |
| `/projects/:id/items`    | Items table      | owners, adjudicators, admins             |
| `/projects/:id/members`  | Members          | everyone reads; owners and admins manage |
| `/projects/:id/imports`  | Import + history | owners, admins                           |
| `/projects/:id/settings` | Settings         | owners, admins                           |

Everything but `/login` sits under `RequireAuth` and the `AppShell`. A section a user may not use
is left out of the navigation, and its page explains why if the URL is opened directly; no
request is made on that user's behalf. That holds for `/users` (the note names the 403), for
the review pages of someone who is not a reviewer, and for the workspace of a project that is
not active: nothing is claimed there.

The workspace is loaded with `lazyPage` (`React.lazy` below the shell), so the shell and the
project header stay on screen with a loading state while its chunk arrives, and focus moves to
its heading once it is there. Production build at the end of milestone 2: entry 140.3 kB gzip,
workspace chunk 8.5 kB gzip (one 132.5 kB bundle at v0.1.0).

## App shell and navigation

- `AppShell` renders the skip link, the `banner` (product name, main navigation, account menu)
  and `main`. Project pages add a second `navigation` landmark named "Project".
- **Focus on navigation**: when the pathname changes, the shell focuses the deepest
  `PageHeading` on the page (`data-page-heading`, `tabindex="-1"`), so a screen reader announces
  the new page and Tab continues from its top. A change of query string alone (the item filters)
  does not move focus.
- **Titles**: every page calls `usePageTitle`, giving `<page> · kappa-desk`.
- **Session**: `useMe` holds the current user. `RequireAuth` sends signed-out users to `/login`
  with the page they wanted, and `LoginPage` returns them there (in-app paths only). A `401`
  from any request clears the cached user in `queryClient.ts`, which routes to login the same
  way and back to the original URL afterwards. Signing out deliberately goes to `/login`
  without a return path.

## Shared components (`src/components`)

| Component                               | Notes                                                                 |
| --------------------------------------- | --------------------------------------------------------------------- |
| `Button`                                | variants primary/secondary/danger/ghost; `loading` keeps focus by using `aria-disabled`, not `disabled` |
| `Field`                                 | label, hint and error wired to the control through a render prop (`id`, `aria-describedby`, `aria-invalid`, `aria-required`) |
| `TextInput` `TextArea` `Select` `Checkbox` `Radio` | native controls styled from the tokens                     |
| `Dialog`, `ConfirmDialog`               | modal, portal, focus trap, Esc and backdrop close, focus returns to the opener |
| `Table`                                 | typed columns, caption, row headers; scrolls sideways inside a focusable region |
| `Pagination`                            | "Load more" for keyset lists, a polite count, an inline error with retry for a failed next page |
| `Toast` (`ToastProvider`, `useToast`)   | polite `aria-live` region named "Notifications". Success leaves after 6 s; an error stays until dismissed (its button, or Escape from anywhere unless a dialog is open). The page keeps room under its content while toasts show, so nothing under one is out of reach; a repeated message is shown once, at most 3 at a time |
| `LoadingState` `EmptyState` `ErrorState` | the three non-data states every async view renders; `ErrorState` has Retry |
| `Alert` `Badge` `Spinner` `PageHeading` | small building blocks                                                |
| `lazyPage`                              | a page fetched when its route is first opened; loading state inside the shell, then focus on the page heading |

Helpers: `formErrors.ts` (`applyFieldErrors` puts the API's `details` on react-hook-form fields),
`format.ts` (dates), `usePageTitle`.

## Keyboard map

Everything is reachable with Tab / Shift+Tab and operated with Enter or Space. Beyond that:

| Where                     | Keys                         | Effect                                           |
| ------------------------- | ---------------------------- | ------------------------------------------------ |
| Anywhere                  | Tab from the top of the page | reveals "Skip to main content"                   |
| Any dialog                | Esc                          | closes it; focus returns to the control that opened it |
| Anywhere, no dialog open  | Esc                          | dismisses the newest notification                |
| Any dialog                | Tab / Shift+Tab              | cycle inside the dialog only                     |
| Any form                  | Enter in a text field        | submits (not in the review workspace, see below) |
| Rubric editor, in a criterion | Alt+Up / Alt+Down        | moves that criterion; focus stays on the same control and the move is announced |
| Rubric editor             | Up / Down buttons            | same move, for pointer and switch users          |
| Tables wider than the screen | arrow keys on the focused table region | scroll it sideways                  |

### Review workspace

The same list is in the app: press `?` in the workspace, or use its "Keyboard shortcuts" button.
The *current criterion* is the one with the coloured bar; it follows focus.

| Keys | Effect |
| ---- | ------ |
| `1` … `9` | choose that option of the current criterion (`0`: the tenth). The n-th key is the n-th option, whatever value the scale starts at; each option shows its key |
| `j` or Down | next criterion; focus goes to its chosen value, or its first when none is chosen |
| `k` or Up | previous criterion |
| Left / Right | change the value, when a value has focus (the browser's own radio keys) |
| `r` | write the rationale of the current criterion |
| `Ctrl+Enter` or `Cmd+Enter` | submit and go to the next item. Works in text fields too |
| `s` | skip: give the item back to the queue (asks first when something was entered) |
| `Esc` | leave a text field: focus returns to the criterion's scale and the keys work again |
| `?` | show the list |

When the keys are off:

- **While typing.** In a rationale or the overall comment every key is a character; only `Esc`
  and the submit chord act. A plain Enter never submits a review.
- **While a dialog is open** (help, skip confirmation, lease recovery).
- **With Ctrl, Alt or Cmd held**, except the submit chord: browser shortcuts stay the browser's.
- **Up / Down inside the item pane**, where they scroll the prompt and response.

Where focus goes: after choosing a value, on that value; after a blocked or refused submit, on
the first field with a message; after a submit, on the heading of the next item (a status
region says which item arrived); after skipping, on the heading of the reviewer home; after a
dialog closes, on the control that opened it or that had focus before; after claiming an
expired item again, where it was.

### Rubric editor

After adding a criterion focus moves to its title; after removing one, to its neighbour's Remove
button (or to Add criterion when none is left); after saving, it stays on the control the save
was made from.

## Accessibility approach

- Semantic HTML first: landmarks, one `h1` per page, real `button`/`a`/`table`/`fieldset`
  elements; ARIA only where HTML has no element (dialog, live regions, `aria-current`).
- Every control has a visible label. Errors are text plus an icon (never colour alone), are tied
  to their control with `aria-describedby` and set `aria-invalid`; on a failed submit focus moves
  to the first invalid field.
- A visible focus ring on every interactive element (`:focus-visible`, from the tokens).
- Status changes that do not move focus are announced through `role="status"` or the toast region.
- Client-side validation (zod, mirroring SPEC 3.3) runs before any request; the API's `422`
  details are then mapped onto the same fields, so both layers read the same way.
- Responsive from 375px: forms collapse to one column, tables scroll inside their own region and
  the document never scrolls sideways.
- Tests: every page test ends with `expectNoAxeViolations(container)`. Two axe rules are off in
  jsdom only, because it cannot compute them: `color-contrast` (no layout or canvas) and
  `label-content-name-mismatch` (needs canvas text metrics). Contrast is handled in the tokens.

## Review workspace

`features/review`. One item at a time: the item on the left (prompt, response, metadata), the
rubric on the right; one column under 900 px. The model label is rendered only when the API
sends one, so in a blind project it is nowhere in the DOM.

- **Claiming** is a query (`useCurrentAssignment`): opening the workspace claims the next item
  or resumes the one in progress, exactly once however often the page renders. The workspace
  component is keyed by *item*, not assignment, so a re-claim of the same item keeps every
  entry and the focus.
- **Draft autosave** (`draftSaver.ts`, no React inside, so tests drive it with a fake clock):
  800 ms after the last edit, one request at a time, always the latest state. Status: "Saving…",
  "Saved", "Offline, will retry" (network failure or 5xx; retried after 2, 5, 10, then every
  30 s, and at once on the browser's `online` event), "Not saved" (the API refused it). Only
  going offline and coming back are announced; the rest is visible text.
- **Nothing typed is lost.** Leaving the workspace sends an unsaved draft at once. Closing the
  tab while something is unsaved asks first (`beforeunload`). Until the API has an edit, the
  draft is also kept in `localStorage` under `kd.review-draft.<user id>.<item id>` and restored
  when that item is opened again; the copy is removed once the API has the draft, and after a
  submit or a skip. A failed submit keeps the form as it was.
- **Lease.** The countdown is a `role="timer"` in its own component. At 2 minutes a warning
  with "Extend now" appears and is announced once, through a separate live region whose text
  does not change with the clock. A heartbeat goes out every 60 s while the tab is visible, and
  once when it becomes visible again; a hidden tab sends none. At zero the client asks the API
  with one more heartbeat before it declares anything, because the two clocks may differ.
- **Submit.** Every criterion needs a value; a required rationale needs text; rationale at most
  2000 and comment at most 4000 characters after trimming. Messages are tied to their controls
  and focus goes to the first. The `details` of a 422 use the names `scores.<criterion id>.value`,
  `scores.<criterion id>.rationale` and `comment` and land on the same controls; a detail that
  names no field of the form is shown above the buttons. Then the next item is claimed.
- **Skip** releases the item and returns to the reviewer home. It does not claim the next item:
  see the note on released items below.
- **Lease expired.** A 409 `lease_expired` from a draft save, a heartbeat or a submit stops
  saving, copies the entries to the browser and opens a dialog: "Claim again" or "Back to your
  queue". The same item under a new assignment keeps the entries, saves them to the new
  assignment at once and can be submitted. If another reviewer took the slot meanwhile, the
  entries are shown read-only above whatever the claim returned, until the reviewer discards
  them. The dialog can be closed; a notice with "Claim again" stays, and a submit asks again.
  409 `assignment_closed` makes the client fetch the assignment: `submitted` (another tab)
  means move on, anything else is treated as expired.
- **History.** The reviewer home lists submitted reviews (`/assignments/mine`, "Load more");
  each opens a read-only page with the item and the scores given.

### Assumptions about the review API

The Milestone 2 endpoints are in docs/SPEC.md section 3.4 but not in `docs/openapi.json` yet, so
the contract guard cannot check the mock against them. Their shapes are declared beside the
hooks (`src/api/hooks/queue.ts`, `assignments.ts`), marked "pending contract", for the principal
to move into `src/api/types.ts`. Where the spec is silent the client assumes the following; each
is cheap to change, and `contract.test.ts` fails as soon as the document names one of these
endpoints, which is the moment to check them.

| # | Endpoint | Assumption | If it is wrong |
| - | -------- | ---------- | -------------- |
| 1 | `GET /projects/{pid}/queue/summary` | `{available_to_me, submitted_by_me, active_assignment_id}`; `active_assignment_id` is `null` (not absent) when there is none | "Resume review" is not offered |
| 2 | `POST /projects/{pid}/assignments/claim` | 200 with an `Assignment` (the same one when the caller already holds a claim), 204 without a body when nothing is claimable, 409 `project_not_active` outside `active`. The client never claims in a project that is not active | the error state shows the API's message |
| 3 | `Assignment.draft` | may be `{}` or lack criteria or `comment` before the first save; the client fills the gaps | none |
| 4 | `PUT /assignments/{aid}/draft` | body `{scores: {"<criterion id>": {value: number or null, rationale: string}}, comment: string}`, keys are criterion ids as strings; the client always sends every criterion; partial drafts are accepted (`value: null`, empty rationale); the body of the answer is not read | 422 shows "Not saved" and the message |
| 5 | `POST /assignments/{aid}/heartbeat` | no request body; the answer may carry `lease_expires_at` (the mock answers the whole `Assignment`); without it the client assumes now + the project's `lease_minutes` | the countdown is off until the next claim |
| 6 | `POST /assignments/{aid}/submit` | body `{scores: {"<criterion id>": {value: number, rationale: string}}, comment: string}`, text trimmed; the scores travel in the body and are not taken from the saved draft; the body of the answer is not read | submit fails with the API's message, entries kept |
| 7 | 422 of submit and draft | `details[].field` is `scores.<criterion id>.value`, `scores.<criterion id>.rationale` or `comment`; a detail for `scores.<criterion id>` is shown on the value | the message appears above the buttons instead of on its field |
| 8 | `POST /assignments/{aid}/release` | no body, 204; a 409 here means the item is back in the queue already and is treated as success | none |
| 9 | `GET /projects/{pid}/assignments/mine` | `Page` of rows with at least `{id, item: {id, external_id}, submitted_at}` (a whole `Assignment` satisfies this), submitted reviews only, newest first | the list shows wrong or missing cells |
| 10 | `GET /assignments/{aid}` | answers for every status; a submitted assignment has its scores and comment in `draft`; another reviewer's assignment is 404 | the read-only page shows "No value" |
| 11 | 409 codes | `lease_expired` once the lease has passed, `assignment_closed` for a released, expired-and-reclaimed or submitted assignment. Either order is handled: on `assignment_closed` the client fetches the assignment to tell "submitted" from "lost" | none |
| 12 | Clocks | `lease_expires_at` is compared with the browser's clock. A skewed clock shifts the countdown and the warning, never the outcome: the API decides, and the client asks it at zero | the warning comes early or late |
| 13 | Released items | SPEC 3.5.1 excludes only items the reviewer has *submitted*, so an item they skipped is offered to them again by the next claim. Skip therefore goes back to the reviewer home | if the backend does exclude released items, Skip could claim the next item directly |

The mock differs from the backend in two deliberate ways: it does not compute disagreement (an
item with all its reviews is `resolved`), and its validation messages are its own wording.

## User administration

`features/users`, `/users`, admins only; the link is in the main navigation for admins. The
list is `GET /users` with "Load more"; the search sends `q` (a prefix of the email or the name,
as the API defines it) and lives in the address. "New user" creates an account; "Edit" changes
the name and the administrator flag and can set a new password. The edit dialog sends only the
fields that changed and nothing when none did. 409 `email_taken` is shown on the email field,
409 `cannot_demote_self` on the administrator checkbox. Passwords are never shown again after
they are entered and never stored by the client.

## Mock mode

`make fe-mock` (or `VITE_API_MOCK=1`) runs the app against the MSW handlers in
`src/mocks/handlers`, backed by the in-memory database in `src/mocks/fixtures/db.ts`. A reload
resets the data; the mock session survives it (sessionStorage). The handlers enforce what the
contract does: the `X-Requested-With` header, `401`/`403`/`404` by role and membership, `409`
state conflicts, `422` with field details, and keyset pagination.

The review endpoints are mocked with the claim rules of SPEC 3.5.1: leases run on the clock and
expire, an expired or released item goes back to the pool, and submit validates like 3.5.2
(422 with `scores.<id>.value` / `.rationale` details). To watch a lease run out, open the app
once with `?mock_lease_seconds=150` in the address: every lease the mock hands out in that tab
then lasts 150 s (the warning shows after 30 s). `?mock_lease_seconds=0` goes back to the
project's `lease_minutes`. Tests use `setMockLeaseSeconds` or move the fake clock.

Mock accounts all use the password in `MOCK_PASSWORD` (`src/mocks/fixtures/users.ts`):

| Email                 | Role in the seed data                                  |
| --------------------- | ------------------------------------------------------ |
| `admin@kappa.test`    | administrator                                          |
| `olivia@kappa.test`   | owner of both projects                                 |
| `omar@kappa.test`     | owner without projects (empty state)                   |
| `rita@kappa.test` and five more reviewers | reviewers                          |
| `adele@kappa.test`    | adjudicator                                            |

Seed projects: "Support reply tone" (draft, no rubric) and "Summarisation quality" (active,
frozen four-criterion rubric, 60 items, one import).

## Conventions

- **API calls** go through `api.get/post/put/patch/delete` from `src/api/client.ts`. It sends
  the session cookie and the `X-Requested-With: kappa-desk` header, and rejects with a typed
  `ApiError` (`status`, `code`, `details`, `requestId`, raw `body`) for every failure, including
  network failures (`status` 0, code `network_error`).
- **Server state** lives in TanStack Query hooks under `src/api/hooks`, one file per resource,
  each exporting its query keys. Lists use `useInfiniteQuery` over the keyset cursor. Mutations
  update or invalidate the affected keys themselves; components only show the result.
- **Forms** use react-hook-form with a zod schema, `noValidate` on the form, and `Field` for
  every control.
- **Async views** branch on `data === undefined` (pending: `LoadingState`, otherwise
  `ErrorState` with Retry), so a failed refetch or next page never hides data already shown.
- **Types** for the contract live in `src/api/types.ts` and mirror docs/SPEC.md sections 3.4
  and 3.4.1. Changing one is a contract change and goes through the principal.
- **Mocks**: add handlers under `src/mocks/handlers/` and export them from `handlers/index.ts`;
  the same list serves the browser worker and the test server. Match paths as `*/api/v1/...`.
  In tests an unhandled request is an error and the database is reset after each test.
- **Tests**: `renderApp(route)` renders the real route tree at a URL and returns `user` and
  `router`; `renderWithProviders` is for a single component. Sign in with `signInAs(email)`.
- **Tests of anything timed** (the review workspace) use `features/review/testing/workspace.tsx`:
  `installWorkspaceClock` fakes `Date` and the timers, `advance(ms)` moves the clock, `settle`
  and `idle(requests)` wait for requests without moving it, and `recordRequests()` gives the
  exact method, path, query and body of every call. No test asserts on real elapsed time. axe
  needs real timers, so `expectAccessible` restores them and must be a test's last line.
- **Styling**: CSS Modules that use the custom properties from `src/styles/tokens.css`; no
  hard-coded colours, sizes or fonts.

## The contract and the mock

The contract is docs/SPEC.md sections 3.4 and 3.4.1; `src/api/types.ts` is its TypeScript form
and holds every shape of a documented endpoint. The request and answer shapes of the Milestone 2
review endpoints, which the document does not have yet, are declared beside their hooks and
marked "pending contract" (see "Assumptions about the review API").

The mock cannot drift from the backend unnoticed:

- `src/test/contract.ts` validates **every mocked response of every test** against
  `docs/openapi.json`, the document the backend generates from its routes (`make check` fails
  when it is stale). A missing field, a wrong type, an undeclared field, a bare array where a
  list is wrapped, or a status the backend never gives on that route fails the test that
  received it. This applies to handlers a test installs with `server.use` as well.
- A test about an answer no backend gives (the API client's handling of junk) calls
  `allowOffContractAnswers()` first. 5xx answers are exempt: anything between the browser and
  the API can produce one.
- `src/test/contract.test.ts` proves the guard can fail and that the handlers and the document
  cover the same endpoints; an endpoint that has no handler yet is listed there by name, and so
  is every mocked endpoint the document does not name yet (the eight review endpoints). That
  second list fails the test as soon as the document names one of them: from then on the guard
  checks its answers.
- `src/mocks/backendParity.test.ts` pins behaviour the document cannot express (blank lines in
  an import, the codes of the 413 answers, the strict 422).

Known, deliberate differences: validation messages are worded by the mock, not copied from
pydantic, and the mock seed is smaller (60 items, not 600).

Not built yet, and assigned by the principal (SPEC, Milestone 1, scope decision): the item
detail page (`GET /projects/{pid}/items/{iid}`), in Milestone 3. It is the one documented
endpoint without a mock handler.
