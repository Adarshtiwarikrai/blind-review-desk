import { QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect } from 'vitest';
import { configureAxe } from 'vitest-axe';

import { createQueryClient } from '../api/queryClient';
import { ToastProvider } from '../components/Toast';
import { routes } from '../routes';

// jsdom has no layout or canvas, so two axe rules cannot run there and are switched off rather
// than left to fail noisily:
// - colour contrast, which is guaranteed by the tokens in src/styles/tokens.css instead;
// - label-in-name, whose icon-ligature detection draws text on a canvas. Controls that have an
//   `aria-label` keep their visible text inside it by convention ("Remove" -> "Remove Rita").
const axe = configureAxe({
  rules: {
    'color-contrast': { enabled: false },
    'label-content-name-mismatch': { enabled: false },
  },
});

type Router = ReturnType<typeof createMemoryRouter>;

function renderRouter(router: Router): RenderResult {
  return render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <ToastProvider>
        <RouterProvider router={router} future={{ v7_startTransition: true }} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

interface RenderOptions {
  /** Initial URL of the in-memory router. */
  route?: string;
}

/** Render `ui` inside the providers every page needs, with retries off so errors surface at once. */
export function renderWithProviders(
  ui: ReactElement,
  { route = '/' }: RenderOptions = {},
): RenderResult {
  return renderRouter(
    createMemoryRouter([{ path: '*', element: ui }], { initialEntries: [route] }),
  );
}

interface AppRenderResult extends RenderResult {
  user: UserEvent;
  router: Router;
}

/**
 * Render the whole application (real routes, real providers) at `route`. Sign in first with
 * `signInAs` from the mock fixtures unless the test is about the login itself.
 */
export function renderApp(route = '/'): AppRenderResult {
  const router = createMemoryRouter(routes, { initialEntries: [route] });
  return { ...renderRouter(router), user: userEvent.setup(), router };
}

/** Assert that axe finds no accessibility violations in `container`. */
export async function expectNoAxeViolations(container: Element): Promise<void> {
  const results = await axe(container);
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}
