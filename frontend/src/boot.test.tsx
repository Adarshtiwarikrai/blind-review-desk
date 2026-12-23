import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { boot } from './boot';
import { expectNoAxeViolations } from './test/utils';

function mountPoint(): HTMLElement {
  const container = document.createElement('div');
  document.body.append(container);
  return container;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('boot', () => {
  it('explains what to do when the mock API cannot start, instead of a blank page', async () => {
    const container = mountPoint();
    const startMock = vi
      .fn()
      .mockRejectedValue(new Error('Service workers need a secure context.'));

    await act(() => boot(container, { mock: true, startMock }));

    expect(screen.getByRole('heading', { name: 'The demo API could not start' })).toBeVisible();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('http://localhost');
    expect(alert).toHaveTextContent('make up');
    expect(alert).toHaveTextContent('Service workers need a secure context.');
    // The app itself must not start: every request would fail.
    expect(screen.queryByRole('link', { name: /skip to/i })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('starts the app once the mock API runs', async () => {
    const container = mountPoint();
    const startMock = vi.fn().mockResolvedValue(undefined);

    await act(() => boot(container, { mock: true, startMock }));

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeVisible();
  });

  it('does not touch the mock when the app talks to the real API', async () => {
    const container = mountPoint();
    const startMock = vi.fn();

    await act(() => boot(container, { mock: false, startMock }));

    expect(startMock).not.toHaveBeenCalled();
    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeVisible();
  });
});
