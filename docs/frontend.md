# Frontend notes

Owner: Track B. Status: scaffold only.

This file will document the app shell, the shared components, the keyboard map and the
accessibility approach as they are built. What exists today:

## Layout

```
frontend/src/
  main.tsx  App.tsx  routes.tsx
  api/         client.ts (fetch wrapper), errors.ts (ApiError), types.ts (the contract), hooks/
  mocks/       browser.ts, server.ts, handlers/, fixtures/
  components/  shared, feature-agnostic UI
  features/    one folder per feature
  styles/      tokens.css (design tokens), global.css
  test/        setup.ts, utils.tsx
```

## Conventions already in place

- **API calls** go through `api.get/post/put/patch/delete` from `src/api/client.ts`. It sends
  the session cookie and the `X-Requested-With: kappa-desk` header, and rejects with a typed
  `ApiError` (`status`, `code`, `details`, `requestId`) for every failure, including network
  failures (`status` 0, code `network_error`).
- **Types** for every API shape live in `src/api/types.ts` and mirror docs/SPEC.md section 3.4.
  Changing one is a contract change and goes through the principal.
- **Mocks**: add handlers under `src/mocks/handlers/` and export them from `handlers/index.ts`;
  the same list serves the browser worker (`VITE_API_MOCK=1`) and the test server. Match paths
  as `*/api/v1/...`. In tests an unhandled request is an error.
- **Tests**: render with `renderWithProviders` and assert accessibility with
  `expectNoAxeViolations(container)` from `src/test/utils.tsx`.
- **Styling**: CSS Modules that use the custom properties from `src/styles/tokens.css`; no
  hard-coded colours, sizes or fonts.
