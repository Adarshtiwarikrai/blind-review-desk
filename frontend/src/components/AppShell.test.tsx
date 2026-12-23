import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../mocks/fixtures/db';
import { server } from '../mocks/server';
import { expectNoAxeViolations, renderApp } from '../test/utils';

describe('app shell', () => {
  it('has banner, navigation and main landmarks and names the signed-in user', async () => {
    signInAs('olivia@kappa.test');
    const { container } = renderApp('/no/such/page');

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    const banner = screen.getByRole('banner');
    expect(within(banner).getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
    expect(banner).toHaveTextContent('Signed in as Olivia Owner');
    expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { level: 1 }));
    expect(document.title).toBe('Page not found · kappa-desk');
    await expectNoAxeViolations(container);
  });

  it('offers a skip link as the first stop that moves focus to the main content', async () => {
    signInAs('olivia@kappa.test');
    const { user } = renderApp('/no/such/page');
    await screen.findByRole('heading', { level: 1 });

    await user.tab();
    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skipLink).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('moves focus to the heading of the new page after a navigation', async () => {
    signInAs('olivia@kappa.test');
    const { user, router } = renderApp('/no/such/page');
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });

    await user.click(screen.getByRole('link', { name: 'Go to projects' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(screen.getByRole('heading', { level: 1, name: 'Projects' })).toHaveFocus();
    expect(document.title).toBe('Projects · kappa-desk');
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
  });

  it('signs out and leaves no way back to the previous page', async () => {
    signInAs('olivia@kappa.test');
    const { user, router } = renderApp('/no/such/page');

    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(router.state.location.state).toBeNull();
    expect(db.sessionUserId).toBeNull();
  });

  it('reports a failed sign-out and keeps the user signed in', async () => {
    signInAs('olivia@kappa.test');
    server.use(http.post('*/api/v1/auth/logout', () => HttpResponse.error()));
    const { user, router } = renderApp('/no/such/page');

    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    const notifications = screen.getByRole('region', { name: 'Notifications' });
    expect(await within(notifications).findByText(/could not reach the server/i)).toBeVisible();
    expect(router.state.location.pathname).toBe('/no/such/page');
  });
});
