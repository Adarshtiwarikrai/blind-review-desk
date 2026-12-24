# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-24

Milestone 2: the review loop. Reviewers can claim, score and submit items. Agreement
statistics, adjudication and export (Milestone 3) are not part of this release.

### Added

- Review queue: a reviewer claims the next item of an active project under a lease. Two
  reviewers never get the same slot, nobody is handed an item they already reviewed, and a
  lease that runs out returns the item to the queue. The claim is one SQL statement using
  `FOR UPDATE SKIP LOCKED` on a partial index.
- Review workspace: prompt and response beside the rubric, scoring by keyboard (number keys,
  `j`/`k` or arrows between criteria, `r` for the rationale, Ctrl+Enter to submit, `s` to
  skip, `?` for the list), a lease countdown with a warning at two minutes, and heartbeats while the
  tab is visible.
- Draft autosave with a visible status, retries while offline, and a copy kept in the browser
  until the review is submitted or skipped.
- Submit with validation against the rubric; when an item has all its reviews the API computes
  the disagreement between them and either resolves the item with consensus scores or marks it
  for adjudication.
- Reviewer home: how many items are available, how many of them were skipped before, the item
  in progress, and the history of submitted reviews with a read-only view of each.
- Blind projects: the model label is left out of everything a reviewer receives.
- User administration screen for administrators: list, create, and edit accounts (name, role,
  active or not, a new password).
- Owners can edit the wording of a criterion after the rubric is published (name, description,
  scale labels); what is scored cannot change.
- Status filter on the project list.
- Seed data for the review loop: the active demo project needs three reviews per item, and
  its 600 items are in an order that does not reveal the model.
- `backend/scripts/bench.py`: claim latency under contention, the query plan of the claim, and
  the database's share of the time.

### Changed

- An archived project is read-only: its settings, its criteria and the reviews in progress
  answer 409 `project_archived`, and archiving ends the claims that are open. Members can
  still be changed.
- Skipping an item moves it behind every other item for the reviewer who skipped it, instead
  of handing it straight back.
- Removing a reviewer from a project, or giving them another role, ends their claim at once.
- The API contract for the review endpoints is in docs/SPEC.md section 3.4.2. Assignments
  carry `lease_seconds_remaining`, `skipped_before` and `draft_recovered`; the queue summary
  carries `skipped_by_me`.
- The claim latency target in the specification is restated as what was measured: see
  "Benchmark" in docs/backend.md.

### Fixed

Defects found by the Milestone 2 integration pass, before this release:

- A draft that had been saved was gone when the lease ran out and the item was claimed again.
  The new claim now starts from it, and the browser keeps its own copy as well.
- A browser clock that was ahead by more than the lease made the workspace send heartbeats
  without pause. Lease time now comes from the API in seconds.
- A reviewer who had been removed from the project saw "Offline, will retry" for ever. The
  workspace now says why the review cannot be saved and stops trying.
- The rationale limit was applied before trimming, and comments were stored untrimmed.
- The queue summary examined every available item to count the skipped ones.
- The mock API differed from the real one in the review endpoints.

From Milestone 1:

- The login page sent the next person to the page the previous one had been on.
- The project and rubric forms accepted values the API refuses (more than two decimals, a
  scale outside the allowed range, a 51st criterion).

## [0.1.0] - 2026-12-24

Milestone 1: accounts, projects, rubrics and imports. The review loop (Milestone 2) and the
agreement analytics, adjudication and export (Milestone 3) are not part of this release.

### Added

- Sign-in with email and password (argon2id), cookie sessions, a required CSRF header on every
  state-changing request, and a 15-minute account lockout after five failed attempts.
- User administration API for administrators (`/users`: list, create, update). No screen yet.
- Projects: create, list, settings, and the draft, active, archived life cycle. Publishing
  freezes the rubric; archiving stops imports.
- Project members with the roles owner, reviewer and adjudicator; a project always keeps at
  least one owner.
- Rubric builder: ordinal and nominal criteria with weights, scale labels and an optional
  required rationale; reordering by buttons or Alt+Arrow keys, with announcements for screen
  readers.
- JSONL import of prompt/response items in strict or skip-invalid mode, with a per-line error
  report (physical line numbers, at most 100 errors listed) and an import history.
- Item browser for owners, adjudicators and administrators: keyset pagination and filters by
  external ID prefix, model label and status.
- Demo seed: 10 accounts, 2 projects and 600 items.
- One error envelope for every non-2xx answer, with a request id; the contract details are in
  docs/SPEC.md section 3.4.1.
- `docs/openapi.json`, generated from the application; `make check` fails when it is stale.
- In-browser mock API (`make fe-mock`) whose every answer is validated against
  `docs/openapi.json` in the frontend tests.
- Docker Compose stack, Makefile workflow, GitHub Actions pipeline and a smoke test
  (`make smoke`).

### Fixed

Defects found by the Milestone 1 integration pass, before this first release:

- A NUL character in any text input answered 500; it is now rejected with 422 in every request
  body and text query parameter (401 at login).
- A cursor holding an integer outside the 64-bit range answered 500; it is now 400
  `invalid_cursor`.
- An upload larger than about 6 MB through the development proxy answered 500 instead of 413.
- Import errors about a whole line were reported under a field named `line`.
- An upload without any line was refused with "Some fields are invalid." and no reason.
- The mock API differed from the real one in list shapes, error codes and import behaviour.
- With the mock API enabled, a browser that refuses service workers showed a blank page.
- Error notifications could cover controls until dismissed with the mouse; Escape now dismisses
  them and the page keeps room beneath its content while they are shown.
