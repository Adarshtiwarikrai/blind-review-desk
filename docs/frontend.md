# Frontend notes

Owner: Track B. Status: milestone 1 (accounts, projects, rubrics, import, items table).

## Layout

```
frontend/src/
  main.tsx  App.tsx  routes.tsx
  api/         client.ts (fetch wrapper), errors.ts (ApiError), types.ts (the contract),
               queryClient.ts, hooks/ (one file per resource)
  mocks/       browser.ts, server.ts, handlers/, fixtures/ (in-memory database)
  components/  shared, feature-agnostic UI
  features/    auth, projects (with items/), members, rubric, imports
  styles/      tokens.css (design tokens), global.css
  test/        setup.ts, utils.tsx
```

## Routes

| Path                     | Page             | Who                                      |
| ------------------------ | ---------------- | ---------------------------------------- |
| `/login`                 | Sign in          | signed-out users                         |
| `/projects`              | Project list     | any signed-in user                       |
| `/projects/:id`          | Overview         | project members, admins                  |
| `/projects/:id/rubric`   | Rubric           | editor for owners of a draft, else read-only |
| `/projects/:id/items`    | Items table      | owners, adjudicators, admins             |
| `/projects/:id/members`  | Members          | everyone reads; owners and admins manage |
| `/projects/:id/imports`  | Import + history | owners, admins                           |
| `/projects/:id/settings` | Settings         | owners, admins                           |

Everything but `/login` sits under `RequireAuth` and the `AppShell`. A section a user may not use
is left out of the project navigation, and its page explains why if the URL is opened directly;
no request is made on that user's behalf.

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
| Any form                  | Enter in a text field        | submits                                          |
| Rubric editor, in a criterion | Alt+Up / Alt+Down        | moves that criterion; focus stays on the same control and the move is announced |
| Rubric editor             | Up / Down buttons            | same move, for pointer and switch users          |
| Tables wider than the screen | arrow keys on the focused table region | scroll it sideways                  |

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

## Mock mode

`make fe-mock` (or `VITE_API_MOCK=1`) runs the app against the MSW handlers in
`src/mocks/handlers`, backed by the in-memory database in `src/mocks/fixtures/db.ts`. A reload
resets the data; the mock session survives it (sessionStorage). The handlers enforce what the
contract does: the `X-Requested-With` header, `401`/`403`/`404` by role and membership, `409`
state conflicts, `422` with field details, and keyset pagination.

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
- **Styling**: CSS Modules that use the custom properties from `src/styles/tokens.css`; no
  hard-coded colours, sizes or fonts.

## The contract and the mock

The contract is docs/SPEC.md sections 3.4 and 3.4.1; `src/api/types.ts` is its TypeScript form
and holds every shape the app reads (nothing is declared beside a hook any more).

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
  cover the same endpoints; an endpoint that has no handler yet is listed there by name.
- `src/mocks/backendParity.test.ts` pins behaviour the document cannot express (blank lines in
  an import, the codes of the 413 answers, the strict 422).

Known, deliberate differences: validation messages are worded by the mock, not copied from
pydantic, and the mock seed is smaller (60 items, not 600).

Not built in this milestone, and assigned by the principal (SPEC, Milestone 1, scope decision):
editing a criterion's title or description after publishing (`PATCH /criteria/{id}`), user
administration (`/users`) and a status filter on the project list go to Milestone 2; the item
detail page goes to Milestone 3.
