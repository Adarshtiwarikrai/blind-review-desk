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
| `s` | skip: give the item back to the queue and go on to the next one (asks first when something was entered) |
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
region says which item arrived); after skipping, the same, or on the heading of the reviewer
home when the only item left is one skipped before; after a dialog closes, on the control that
opened it or that had focus before; after claiming an expired item again, where it was.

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
  component is keyed by *item* and by a counter of finished reviews, so a re-claim of the same
  item after an expired lease keeps every entry and the focus, while a review that ended
  (submitted or skipped) never leaves state behind for the next one.
- **Draft autosave** (`draftSaver.ts`, no React inside, so tests drive it with a fake clock):
  800 ms after the last edit, one request at a time, always the latest state. Status: "Saving…",
  "Saved", "Offline, will retry" (network failure or 5xx; retried after 2, 5, 10, then every
  30 s, and at once on the browser's `online` event), "Not saved" (the API refused it, or saving
  is off). Only going offline and coming back are announced; the rest is visible text.
- **Nothing typed is lost.** Leaving the workspace sends an unsaved draft at once. Closing the
  tab while something is unsaved asks first (`beforeunload`). A copy of the draft is kept in
  `localStorage` under `kd.review-draft.<user id>.<item id>` from the first entry **until the
  review is submitted or skipped**, as `{draft, saved}`: `saved` says whether the API had
  confirmed exactly that draft. On opening an item (`Workspace.tsx`):
  - a copy the API never confirmed is restored, with a notice and a "Use the saved draft
    instead" button when the API holds a draft too;
  - a confirmed copy is restored only when the API holds no draft at all;
  - otherwise the API's draft wins: it may have been changed from another browser since.

  The API keeps its side of this too: a claim after an expired lease starts from the draft that
  was saved (`draft_recovered`), and the workspace says "You ran out of time on this item
  earlier. The draft you had saved then was restored."
- **Lease.** The countdown is a `role="timer"` in its own component. How long the lease runs
  comes from the API in seconds (`lease_seconds_remaining`); `api/leaseClock.ts` notes when
  each answer arrived and the countdown ends at "arrival + seconds". The browser's clock only
  measures elapsed time, so a clock that is hours off changes nothing. At 2 minutes a warning
  with "Extend now" appears and is announced once, through a separate live region whose text
  does not change with the clock. A heartbeat goes out every 60 s while the tab is visible, and
  once when it becomes visible again; a hidden tab sends none. At zero the client asks the API
  with one more heartbeat before it declares anything. Heartbeats the page starts by itself are
  at least 5 s apart, whatever the answers say.
- **Submit.** Every criterion needs a value; a required rationale needs text; rationale at most
  2000 and comment at most 4000 characters after trimming. Messages are tied to their controls
  and focus goes to the first. The `details` of a 422 use the names `scores.<criterion id>.value`,
  `scores.<criterion id>.rationale` and `comment` and land on the same controls; a detail that
  names no field of the form is shown above the buttons. Then the next item is claimed.
- **Skip** releases the item and claims the next one. The queue keeps a skipped item behind
  every other item for that reviewer (SPEC 3.5.1), so it only comes back when nothing else is
  left; the workspace then says so ("You skipped this item earlier…"), and skipping it a second
  time returns to the reviewer home, which says that only skipped items are left, instead of
  handing it out a third time.
- **Lease expired.** A 409 `lease_expired` from a draft save, a heartbeat or a submit stops
  saving and opens a dialog: "Claim again" or "Back to your queue". The same item under a new
  assignment keeps the entries, saves them to the new assignment at once and can be submitted.
  If another reviewer took the slot meanwhile, the entries are shown read-only above whatever
  the claim returned, until the reviewer discards them. The dialog can be closed; a notice with
  "Claim again" stays, and a submit asks again. 409 `assignment_closed` makes the client fetch
  the assignment: `submitted` (another tab) means move on, and the toast says that what was
  entered here was not used; `released` (skipped from another tab) is told as that, with "Next
  item"; anything else is treated as expired.
- **Final refusals.** 404 (removed from the project), 403 (no longer a reviewer) and 409
  `project_archived` on any call about the assignment mean that no later call can succeed.
  Saving and heartbeats stop, an alert gives the reason, Submit and Skip are disabled, and
  the form stays on the page with everything typed, to be copied. There is no "Claim again":
  it could not work.
- **History.** The reviewer home lists submitted reviews (`/assignments/mine`, "Load more");
  each opens a read-only page with the item and the scores given.

### What the client relies on in the review API

The review endpoints are part of the contract (SPEC 3.4.2) and of `docs/openapi.json`; every
mocked answer is checked against the document. The table the builders kept here of what the
client assumed before the backend existed is settled; what is left is the short list of things
the client does on purpose:

- It never reads the body of a draft save or a submit: its own state is the newer one.
- It always sends every criterion in a draft (`value: null`, empty rationale where nothing is
  entered) although the API accepts any subset.
- A 409 from `release` other than `project_archived` counts as done: the item is back in the
  queue already, which is what skipping asks for.
- A heartbeat answer without `lease_seconds_remaining` (not something the API sends; a proxy
  that strips bodies) is read as "extended by the project's `lease_minutes` from now".
- The 2000 and 4000 character limits count UTF-16 units in the form and code points in the
  API, so the form is the stricter of the two for text with astral characters.
- Signing out does not release a claimed item; its lease returns it to the queue.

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
expire, an expired or released item goes back to the pool, a skipped item comes after every
other one for the reviewer who skipped it, a claim after an expired lease starts from the saved
draft, an archived project refuses every write and ends its open claims, and submit validates
like 3.5.2 (422 with `scores.<id>.value` / `.rationale` details). To watch a lease run out, open the app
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

The contract is docs/SPEC.md sections 3.4 to 3.4.2; `src/api/types.ts` is its TypeScript form
and holds every shape of a documented endpoint, the review endpoints included. Only the
principal changes that file and the spec.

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
  cover the same endpoints; an endpoint that has no handler yet is listed there by name. The
  list of mocked endpoints the document does not name is empty and asserted to be: a handler
  for an undocumented route fails the test.
- `src/mocks/backendParity.test.ts` and `src/mocks/reviewParity.test.ts` pin behaviour the
  document cannot express (blank lines in an import, the codes of the 413 answers, the strict
  422; the order of checks on a review call, trimming on submit, 404/403 after a membership
  change, the archived rule).
- `src/test/m2RealBackend.test.tsx` and `src/test/realBackendContract.test.tsx` replay answers
  recorded from the real backend through the pages.

Known, deliberate differences: validation messages are worded by the mock, not copied from
pydantic, and the mock seed is not the backend's: 60 items with ids `sum-NNNN` and two reviews
per item, against 600 items `summary-NNNN` and three reviews per item. Tests are written
against the small one; nothing in the app depends on either.

Not built yet, and assigned by the principal (SPEC, Milestone 1, scope decision): the item
detail page (`GET /projects/{pid}/items/{iid}`), in Milestone 3. It is the one documented
endpoint without a mock handler.
