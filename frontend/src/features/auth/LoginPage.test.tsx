import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { MOCK_PASSWORD } from '../../mocks/fixtures/users';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const EMAIL = 'olivia@kappa.test';

describe('login', () => {
  it('sends a signed-out visitor to the login page and back to the requested URL', async () => {
    const { user, router, container } = renderApp('/projects/2/items?status=open');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(document.title).toBe('Sign in · kappa-desk');
    await expectNoAxeViolations(container);

    await user.type(screen.getByRole('textbox', { name: /email/i }), EMAIL);
    await user.type(screen.getByLabelText(/password/i), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/2/items'));
    expect(router.state.location.search).toBe('?status=open');
    expect(db.sessionUserId).toBe(2);
  });

  /** Olivia's session ends while she is on the items page; the app sends her to the login. */
  async function sessionEndsOnItemsPage() {
    signInAs(EMAIL);
    const view = renderApp('/projects/2/items?status=open');
    await screen.findByRole('heading', { level: 1, name: 'Summarisation quality' });
    db.sessionUserId = null;
    // The next request is answered 401.
    await act(() => view.router.navigate('/projects/2/items?status=resolved'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    return view;
  }

  async function signIn(user: ReturnType<typeof renderApp>['user'], email: string) {
    await user.type(screen.getByRole('textbox', { name: /email/i }), email);
    await user.type(screen.getByLabelText(/password/i), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
  }

  it('returns the same person to the page their session ended on', async () => {
    const { user, router } = await sessionEndsOnItemsPage();

    await signIn(user, EMAIL);

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/2/items'));
    expect(router.state.location.search).toBe('?status=resolved');
  });

  it('does not open that page for someone else who signs in next (M1-D9)', async () => {
    const { user, router } = await sessionEndsOnItemsPage();

    // Rita is a reviewer of the same project: the items page is not hers to see.
    await signIn(user, 'rita@kappa.test');

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Projects' })).toBeInTheDocument();
    expect(screen.queryByText(/not found|only owners/i)).not.toBeInTheDocument();
  });

  it('can be completed with the keyboard alone', async () => {
    const { user, router } = renderApp('/login');

    const email = await screen.findByRole('textbox', { name: /email/i });
    expect(email).toHaveFocus();
    await user.keyboard(EMAIL);
    await user.tab();
    expect(screen.getByLabelText(/password/i)).toHaveFocus();
    await user.keyboard(`${MOCK_PASSWORD}{Enter}`);

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
  });

  it('explains wrong credentials without saying which part was wrong', async () => {
    const { user, router } = renderApp('/login');

    await user.type(await screen.findByRole('textbox', { name: /email/i }), EMAIL);
    await user.type(screen.getByLabelText(/password/i), 'not-the-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(router.state.location.pathname).toBe('/login');
    expect(db.sessionUserId).toBeNull();
  });

  it('validates the fields before sending anything', async () => {
    let requests = 0;
    server.use(
      http.post('*/api/v1/auth/login', () => {
        requests += 1;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    const { user } = renderApp('/login');

    await user.type(await screen.findByRole('textbox', { name: /email/i }), 'not-an-email');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const email = screen.getByRole('textbox', { name: /email/i });
    expect(email).toBeInvalid();
    expect(email).toHaveAccessibleDescription('Enter a valid email address.');
    expect(screen.getByLabelText(/password/i)).toHaveAccessibleDescription('Enter your password.');
    expect(email).toHaveFocus();
    expect(requests).toBe(0);
  });

  it('tells a locked-out user when to try again', async () => {
    const account = db.users.find((candidate) => candidate.email === EMAIL);
    if (!account) throw new Error('Missing fixture user');
    account.locked_until = Date.now() + 60_000;
    const { user } = renderApp('/login');

    await user.type(await screen.findByRole('textbox', { name: /email/i }), EMAIL);
    await user.type(screen.getByLabelText(/password/i), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This account is locked after too many failed attempts. Try again in 15 minutes.',
    );
  });

  it('shows field errors that only the server can produce', async () => {
    server.use(
      http.post('*/api/v1/auth/login', () =>
        HttpResponse.json(
          {
            error: {
              code: 'validation_failed',
              message: 'Some fields are invalid.',
              details: [{ field: 'email', issue: 'This address is not allowed.' }],
            },
          },
          { status: 422 },
        ),
      ),
    );
    const { user } = renderApp('/login');

    await user.type(await screen.findByRole('textbox', { name: /email/i }), EMAIL);
    await user.type(screen.getByLabelText(/password/i), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    const email = screen.getByRole('textbox', { name: /email/i });
    await waitFor(() => expect(email).toHaveAccessibleDescription('This address is not allowed.'));
    expect(email).toBeInvalid();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('skips the form for someone who is already signed in', async () => {
    signInAs(EMAIL);
    const { router } = renderApp('/login');

    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
  });
});

describe('session check', () => {
  it('offers a retry when the session cannot be checked', async () => {
    signInAs(EMAIL);
    server.use(
      http.get(
        '*/api/v1/auth/me',
        () =>
          HttpResponse.json(
            { error: { code: 'internal_error', message: 'Internal server error.', details: [] } },
            { status: 500 },
          ),
        { once: true },
      ),
    );
    const { user, router } = renderApp('/projects');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check your session');
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/projects');
  });
});
