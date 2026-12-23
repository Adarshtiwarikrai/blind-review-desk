import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect } from 'vitest';
import { configureAxe } from 'vitest-axe';

// jsdom has no layout or canvas, so axe cannot compute colour contrast there. Contrast is
// guaranteed by the tokens in src/styles/tokens.css instead.
const axe = configureAxe({ rules: { 'color-contrast': { enabled: false } } });

interface RenderOptions {
  /** Initial URL of the in-memory router. */
  route?: string;
}

/** Render `ui` inside the providers every page needs, with retries off so errors surface at once. */
export function renderWithProviders(
  ui: ReactElement,
  { route = '/' }: RenderOptions = {},
): RenderResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter([{ path: '*', element: ui }], { initialEntries: [route] });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} future={{ v7_startTransition: true }} />
    </QueryClientProvider>,
  );
}

/** Assert that axe finds no accessibility violations in `container`. */
export async function expectNoAxeViolations(container: Element): Promise<void> {
  const results = await axe(container);
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}
