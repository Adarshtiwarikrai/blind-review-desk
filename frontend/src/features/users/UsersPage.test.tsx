import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';
import { recordRequests } from '../review/testing/requests';

const ADMIN = 'admin@kappa.test';
// A value for the mock API only; no real account has it.
const NEW_PASSWORD = 'mock-only-passphrase';

const requests = recordRequests();

const usersTable = () => screen.findByRole('table', { name: 'Users' });
const userRequests = () => requests.all.filter(({ path }) => path.startsWith('/users'));
const mainNav = () => screen.getByRole('navigation', { name: 'Main' });

function addUsers(count: number) {
  for (let index = 0; index < count; index += 1) {
    db.users.push({
      id: 200 + index,
      email: `guest${index}@kappa.test`,
      display_name: `Guest ${index}`,
      is_admin: false,
      password: NEW_PASSWORD,
      failed_logins: 0,
      locked_until: null,
    });
  }
}

describe('users page', () => {
  it('lists every account for an administrator and marks their own', async () => {
    signInAs(ADMIN);
    const { container } = renderApp('/users');

    const table = await usersTable();
    expect(within(table).getAllByRole('row')).toHaveLength(11);
    const own = within(table).getByRole('row', { name: /ada admin \(you\)/i });
    expect(own).toHaveTextContent('admin@kappa.test');
    expect(own).toHaveTextContent('Administrator');
    expect(within(table).getByRole('row', { name: /rita reviewer/i })).toHaveTextContent('User');
    expect(screen.getByRole('heading', { level: 1, name: 'Users' })).toBeInTheDocument();
    expect(within(mainNav()).getByRole('link', { name: 'Users' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByText('Showing all 10 users')).toBeInTheDocument();
    expect(document.title).toContain('Users');
    await expectNoAxeViolations(container);
  });

  it('shows a non-admin the 403 note, makes no request and offers no link to the page', async () => {
    signInAs('olivia@kappa.test');
    const { container } = renderApp('/users');

    expect(await screen.findByText(/you do not have access to this page \(403\)/i)).toBeVisible();
    expect(screen.getByText(/only administrators manage user accounts/i)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New user' })).not.toBeInTheDocument();
    expect(within(mainNav()).queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
    expect(userRequests()).toEqual([]);
  });

  it('searches by the start of an email or a name and keeps the search in the address', async () => {
    signInAs(ADMIN);
    const { user, router } = renderApp('/users');
    await usersTable();

    await user.type(screen.getByRole('searchbox', { name: 'Search users' }), 'r{Enter}');

    await waitFor(async () =>
      expect(within(await usersTable()).getAllByRole('row')).toHaveLength(7),
    );
    expect(router.state.location.search).toBe('?q=r');
    expect(screen.getByRole('searchbox', { name: 'Search users' })).toHaveFocus();
    expect(screen.getByText('Showing all 6 users')).toBeInTheDocument();
    expect(requests.to('GET', '/users').at(-1)).toBeDefined();

    const search = screen.getByRole('searchbox', { name: 'Search users' });
    await user.clear(search);
    await user.type(search, 'Omar');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(async () =>
      expect(within(await usersTable()).getAllByRole('row')).toHaveLength(2),
    );
    expect(screen.getByRole('row', { name: /omar owner/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(async () =>
      expect(within(await usersTable()).getAllByRole('row')).toHaveLength(11),
    );
    expect(router.state.location.search).toBe('');
    expect(screen.getByRole('searchbox', { name: 'Search users' })).toHaveValue('');
    expect(screen.getByRole('searchbox', { name: 'Search users' })).toHaveFocus();
  });

  it('says so when the search finds nobody', async () => {
    signInAs(ADMIN);
    const { container } = renderApp('/users?q=zz');

    expect(await screen.findByText('No users found')).toBeInTheDocument();
    expect(screen.getByText(/no email or name starts with “zz”/i)).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search users' })).toHaveValue('zz');
    await expectNoAxeViolations(container);
  });

  it('loads more users on request', async () => {
    signInAs(ADMIN);
    addUsers(20);
    const { user } = renderApp('/users');

    expect(within(await usersTable()).getAllByRole('row')).toHaveLength(26);
    await user.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('Showing all 30 users')).toBeInTheDocument();
    expect(within(await usersTable()).getAllByRole('row')).toHaveLength(31);
  });

  it('shows an error state with a working Retry when the list fails to load', async () => {
    signInAs(ADMIN);
    server.use(http.get('*/api/v1/users', () => HttpResponse.error(), { once: true }));
    const { user, container } = renderApp('/users');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the users');
    await expectNoAxeViolations(container);
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await usersTable()).toBeInTheDocument();
  });
});

describe('creating a user', () => {
  async function openDialog() {
    signInAs(ADMIN);
    const view = renderApp('/users');
    await usersTable();
    await view.user.click(screen.getByRole('button', { name: 'New user' }));
    return { ...view, dialog: screen.getByRole('dialog', { name: 'New user' }) };
  }

  it('creates the account and shows it in the list', async () => {
    const { user, dialog } = await openDialog();
    expect(within(dialog).getByRole('textbox', { name: 'Email' })).toHaveFocus();
    await expectNoAxeViolations(document.body);

    await user.keyboard('nora@kappa.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Nora New');
    await user.type(within(dialog).getByLabelText(/^Password/), NEW_PASSWORD);
    await user.click(within(dialog).getByRole('checkbox', { name: /administrator/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(requests.to('POST', '/users')[0]?.body).toEqual({
      email: 'nora@kappa.test',
      display_name: 'Nora New',
      password: NEW_PASSWORD,
      is_admin: true,
    });
    expect(await screen.findByRole('row', { name: /nora new/i })).toHaveTextContent(
      'Administrator',
    );
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Account for Nora New created.',
    );
    expect(screen.getByRole('button', { name: 'New user' })).toHaveFocus();
  });

  it('checks the fields before anything is sent', async () => {
    const { user, dialog } = await openDialog();

    await user.type(within(dialog).getByRole('textbox', { name: 'Email' }), 'not-an-email');
    await user.type(within(dialog).getByLabelText(/^Password/), 'short');
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }));

    const email = within(dialog).getByRole('textbox', { name: 'Email' });
    await waitFor(() => expect(email).toBeInvalid());
    expect(email).toHaveAccessibleDescription(/enter an email address, like name@example\.org/i);
    expect(email).toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(
      /enter a name/i,
    );
    expect(within(dialog).getByLabelText(/^Password/)).toHaveAccessibleDescription(
      /enter at least 10 characters/i,
    );
    expect(requests.to('POST', '/users')).toEqual([]);
    await expectNoAxeViolations(document.body);
  });

  it('shows email_taken on the email field and keeps what was entered', async () => {
    const { user, dialog } = await openDialog();

    await user.type(within(dialog).getByRole('textbox', { name: 'Email' }), 'Rita@kappa.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Rita Again');
    await user.type(within(dialog).getByLabelText(/^Password/), NEW_PASSWORD);
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }));

    const email = within(dialog).getByRole('textbox', { name: 'Email' });
    await waitFor(() =>
      expect(email).toHaveAccessibleDescription(/an account with this email already exists/i),
    );
    expect(email).toBeInvalid();
    expect(email).toHaveFocus();
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Rita Again');
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(db.users).toHaveLength(10);
    await expectNoAxeViolations(document.body);
  });

  it('shows a failure that belongs to no field above the form', async () => {
    const { user, dialog } = await openDialog();
    server.use(http.post('*/api/v1/users', () => HttpResponse.error(), { once: true }));

    await user.type(within(dialog).getByRole('textbox', { name: 'Email' }), 'nora@kappa.test');
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Nora New');
    await user.type(within(dialog).getByLabelText(/^Password/), NEW_PASSWORD);
    await user.click(within(dialog).getByRole('button', { name: 'Create user' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not reach the server.',
    );
  });
});

describe('editing a user', () => {
  async function openDialog(name: string) {
    signInAs(ADMIN);
    const view = renderApp('/users');
    const table = await usersTable();
    await view.user.click(within(table).getByRole('button', { name: `Edit ${name}` }));
    return { ...view, dialog: screen.getByRole('dialog', { name: `Edit ${name}` }) };
  }
  const patches = () => requests.to('PATCH', /^\/users\/\d+$/);

  it('renames an account, sending only the name', async () => {
    const { user, dialog } = await openDialog('Rita Reviewer');
    const name = within(dialog).getByRole('textbox', { name: 'Name' });
    expect(name).toHaveFocus();
    expect(name).toHaveValue('Rita Reviewer');
    expect(dialog).toHaveTextContent('rita@kappa.test');
    await expectNoAxeViolations(document.body);

    await user.clear(name);
    await user.type(name, 'Rita Rivera{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()).toHaveLength(1);
    expect(patches()[0]).toMatchObject({ path: '/users/4', body: { display_name: 'Rita Rivera' } });
    expect(patches()[0]?.body).toEqual({ display_name: 'Rita Rivera' });
    expect(await screen.findByRole('row', { name: /rita rivera/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Rita Rivera' })).toHaveFocus();
  });

  it('makes an account an administrator, sending only the flag', async () => {
    const { user, dialog } = await openDialog('Omar Owner');

    await user.click(within(dialog).getByRole('checkbox', { name: /administrator/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()[0]?.body).toEqual({ is_admin: true });
    expect(await screen.findByRole('row', { name: /omar owner/i })).toHaveTextContent(
      'Administrator',
    );
  });

  it('resets a password, sending only the password, and says it took effect', async () => {
    const { user, dialog } = await openDialog('Ravi Reviewer');

    await user.type(within(dialog).getByLabelText(/^New password/), NEW_PASSWORD);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()[0]).toMatchObject({ path: '/users/5' });
    expect(patches()[0]?.body).toEqual({ password: NEW_PASSWORD });
    expect(db.users.find(({ id }) => id === 5)?.password).toBe(NEW_PASSWORD);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Ravi Reviewer saved. The new password works from now on.',
    );
  });

  it('refuses a new password that is too short, and sends nothing', async () => {
    const { user, dialog } = await openDialog('Ravi Reviewer');
    const password = within(dialog).getByLabelText(/^New password/);

    await user.type(password, 'short{Enter}');

    await waitFor(() => expect(password).toBeInvalid());
    expect(password).toHaveAccessibleDescription(/enter at least 10 characters/i);
    expect(patches()).toEqual([]);
  });

  it('sends nothing when nothing was changed', async () => {
    const { user, dialog } = await openDialog('Rita Reviewer');

    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()).toEqual([]);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Nothing to save',
    );
  });

  it('shows cannot_demote_self on the administrator checkbox', async () => {
    const { user, dialog } = await openDialog('Ada Admin');
    const flag = within(dialog).getByRole('checkbox', { name: /administrator/i });
    expect(flag).toBeChecked();

    await user.click(flag);
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(flag).toHaveAccessibleDescription('You cannot remove your own administrator rights.'),
    );
    expect(flag).toBeInvalid();
    expect(flag).toHaveFocus();
    expect(patches()[0]?.body).toEqual({ is_admin: false });
    expect(db.users.find(({ id }) => id === 1)?.is_admin).toBe(true);
    await expectNoAxeViolations(document.body);
  });

  it('shows an administrator their own new name in the header at once', async () => {
    const { user, dialog } = await openDialog('Ada Admin');
    const name = within(dialog).getByRole('textbox', { name: 'Name' });

    await user.clear(name);
    await user.type(name, 'Ada Lovelace{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('banner')).toHaveTextContent('Signed in as Ada Lovelace');
  });

  it('closes on Cancel without saving and returns focus to the row', async () => {
    const { user, dialog } = await openDialog('Rita Reviewer');

    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), ' changed');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(patches()).toEqual([]);
    expect(screen.getByRole('button', { name: 'Edit Rita Reviewer' })).toHaveFocus();
  });
});
