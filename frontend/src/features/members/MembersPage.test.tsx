import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const OWNER = 'olivia@kappa.test';

const membersOf = (projectId: number) =>
  db.members.filter((member) => member.project_id === projectId);

async function findMembersTable() {
  return screen.findByRole('table', { name: 'Project members' });
}

describe('members', () => {
  it('lists the members with their roles and marks the signed-in user', async () => {
    signInAs(OWNER);
    const { container } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);

    const table = await findMembersTable();
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    const me = within(table).getByRole('row', { name: /olivia owner \(you\)/i });
    expect(within(me).getByRole('combobox', { name: 'Role of Olivia Owner' })).toHaveValue('owner');
    expect(within(table).getByRole('button', { name: 'Remove Rita Reviewer' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Members' })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('is read-only for members who are not owners', async () => {
    signInAs('rita@kappa.test');
    renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);

    const table = await findMembersTable();
    expect(within(table).getByRole('row', { name: /adele adjudicator/i })).toHaveTextContent(
      'Adjudicator',
    );
    expect(within(table).queryByRole('combobox')).not.toBeInTheDocument();
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Add member' })).not.toBeInTheDocument();
  });

  it('adds a member by email from the keyboard and is ready for the next one', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    const table = await findMembersTable();
    const form = screen.getByRole('form', { name: 'Add member' });
    const email = within(form).getByRole('textbox', { name: /email/i });

    email.focus();
    await user.keyboard('Ravi@kappa.test');
    await user.tab();
    const role = within(form).getByRole('combobox', { name: /role/i });
    expect(role).toHaveFocus();
    await user.selectOptions(role, 'adjudicator');
    await user.tab();
    expect(within(form).getByRole('button', { name: 'Add member' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(await within(table).findByRole('row', { name: /ravi reviewer/i })).toBeInTheDocument();
    expect(membersOf(DRAFT_PROJECT_ID)).toContainEqual(
      expect.objectContaining({ user_id: 5, role: 'adjudicator' }),
    );
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Ravi Reviewer added as adjudicator.',
    );
    expect(email).toHaveValue('');
    expect(email).toHaveFocus();
  });

  it('explains an unknown address and an existing member on the email field', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    await findMembersTable();
    const form = screen.getByRole('form', { name: 'Add member' });
    const email = within(form).getByRole('textbox', { name: /email/i });
    const submit = within(form).getByRole('button', { name: 'Add member' });

    await user.type(email, 'nobody@kappa.test');
    await user.click(submit);
    await waitFor(() =>
      expect(email).toHaveAccessibleDescription(/no account uses this email address/i),
    );
    expect(email).toBeInvalid();
    expect(email).toHaveFocus();

    await user.clear(email);
    await user.type(email, 'rita@kappa.test');
    await user.click(submit);
    await waitFor(() =>
      expect(email).toHaveAccessibleDescription(/already a member of the project/i),
    );
    expect(membersOf(DRAFT_PROJECT_ID)).toHaveLength(3);
  });

  it('does not send a malformed address', async () => {
    signInAs(OWNER);
    let requests = 0;
    server.use(
      http.post('*/api/v1/projects/:pid/members', () => {
        requests += 1;
      }),
    );
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    await findMembersTable();
    const form = screen.getByRole('form', { name: 'Add member' });

    await user.type(within(form).getByRole('textbox', { name: /email/i }), 'rita');
    await user.click(within(form).getByRole('button', { name: 'Add member' }));

    expect(within(form).getByRole('textbox', { name: /email/i })).toHaveAccessibleDescription(
      /enter a valid email address/i,
    );
    expect(requests).toBe(0);
  });

  it('changes a role from the select and confirms it', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    const table = await findMembersTable();

    await user.selectOptions(
      within(table).getByRole('combobox', { name: 'Role of Rita Reviewer' }),
      'Adjudicator',
    );

    await waitFor(() =>
      expect(membersOf(DRAFT_PROJECT_ID)).toContainEqual(
        expect.objectContaining({ user_id: 4, role: 'adjudicator' }),
      ),
    );
    expect(
      await within(table).findByRole('combobox', { name: 'Role of Rita Reviewer' }),
    ).toHaveValue('adjudicator');
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Rita Reviewer is now adjudicator.',
    );
  });

  it('refuses to demote the last owner and keeps the role', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    const table = await findMembersTable();
    const select = within(table).getByRole('combobox', { name: 'Role of Olivia Owner' });

    await user.selectOptions(select, 'reviewer');

    const notifications = screen.getByRole('region', { name: 'Notifications' });
    expect(
      await within(notifications).findByText(/a project must keep at least one owner/i),
    ).toBeInTheDocument();
    expect(select).toHaveValue('owner');
  });

  it('removes a member only after confirmation and keeps focus on the page', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    const table = await findMembersTable();

    const remove = within(table).getByRole('button', { name: 'Remove Rita Reviewer' });
    await user.click(remove);
    const dialog = screen.getByRole('dialog', { name: 'Remove Rita Reviewer?' });
    await user.keyboard('{Escape}');
    expect(membersOf(DRAFT_PROJECT_ID)).toHaveLength(3);
    expect(remove).toHaveFocus();
    expect(dialog).not.toBeInTheDocument();

    await user.keyboard('{Enter}');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove member' }),
    );

    await waitFor(() =>
      expect(within(table).queryByRole('row', { name: /rita reviewer/i })).not.toBeInTheDocument(),
    );
    expect(membersOf(DRAFT_PROJECT_ID)).toHaveLength(2);
    expect(screen.getByRole('heading', { level: 2, name: 'Members' })).toHaveFocus();
  });

  it('explains inside the dialog why the last owner cannot be removed', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/members`);
    const table = await findMembersTable();

    await user.click(within(table).getByRole('button', { name: 'Remove Olivia Owner' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove member' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A project must keep at least one owner.',
    );
    expect(membersOf(DRAFT_PROJECT_ID)).toHaveLength(3);
  });

  it('offers a retry when the members fail to load', async () => {
    signInAs(OWNER);
    server.use(
      http.get(`*/api/v1/projects/${ACTIVE_PROJECT_ID}/members`, () => HttpResponse.error(), {
        once: true,
      }),
    );
    const { user } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/members`);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the members');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(within(await findMembersTable()).getAllByRole('row')).toHaveLength(10);
  });
});
