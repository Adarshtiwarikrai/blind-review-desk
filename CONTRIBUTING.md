# Contributing

The build spec, [docs/SPEC.md](docs/SPEC.md), is the single source of truth. If something there is
ambiguous, ask the principal; do not guess.

## Ownership

Parallel work stays conflict-free because each track writes only in its own area:

| Who | May write |
|---|---|
| Track A (backend) | `backend/`, `db/`, `docs/openapi.json`, `docs/backend.md` |
| Track B (frontend) | `frontend/`, `docs/frontend.md` |
| Tester | `scripts/smoke.sh` |
| Principal | everything else (`README.md`, `.github/`, `docker-compose.yml`, `Makefile`, ...) |

Each milestone in the spec lists the exact files a track owns. ADRs go in `docs/decisions/` as
`NNNN-title.md`; the author owns their own file. `frontend/src/api/types.ts` is the shared API
contract: a change to it goes through the principal.

## Branches

- Branch from `main`: `feat/<slug>`, `fix/<slug>` or `docs/<slug>`,
  for example `feat/m2-claim-queue`, `feat/m2-review-workspace`.
- Rebase on `main` before asking for review.
- The principal reviews and merges with `--no-ff`. Nobody else pushes to `main`.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/), imperative mood, subject of at most
72 characters, body explaining why.

```
<type>(<scope>): <subject>
```

- Types: `feat` `fix` `test` `docs` `refactor` `perf` `build` `ci` `chore`
- Scopes: `api` `web` `db` `ci` `docs`
- Example: `feat(api): claim next item with SKIP LOCKED and lease expiry`

One logical change per commit, with its tests in the same commit. No "wip" commits and no
"fix typo" chains: squash locally before review.

## Before asking for review

Everything runs in Docker (see the README), so the host needs no Node.js or Python.

```sh
make check      # lint, type-check, OpenAPI freshness and tests on both sides
make fe-build   # frontend changes
make up smoke   # the stack still starts and answers
```

## Definition of done

1. The acceptance criteria of the track pass when the tester runs the listed commands on a clean
   clone.
2. Lint, format check, type check and tests are green in Docker; coverage gates are met
   (85% of lines in `backend/app/`, 100% in `backend/app/stats/`).
3. New endpoints have validation, an auth check, error codes, and a test for each of
   401/403/404/422 where applicable.
4. New UI is reachable and operable by keyboard alone, has a visible focus ring, labelled
   controls, loading/empty/error states, and an axe test with no violations.
5. `docs/openapi.json` is regenerated (`make openapi`) or `docs/frontend.md` is updated when
   behaviour changed.
6. No secrets, no dead code, no TODO without an issue reference, no file outside the track's
   ownership touched.

## Code standards in brief

- **Backend**: `routers` (HTTP only) -> `services` (business rules, transactions) -> `repos`
  (SQL only); `stats/` is pure Python. `ruff` (line length 100), `mypy --strict`. API tests go
  through `TestClient` against the real `kappa_test` PostgreSQL: no SQLite, no mocked database.
- **Frontend**: TypeScript `strict` with `noUncheckedIndexedAccess`; no `any`, no
  `// @ts-ignore`, no snapshot tests of whole pages; ESLint with zero warnings; network access in
  tests only through MSW.
