# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
