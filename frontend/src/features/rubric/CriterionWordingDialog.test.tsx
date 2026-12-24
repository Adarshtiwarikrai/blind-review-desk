import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';
import { recordRequests } from '../review/testing/requests';

const OWNER = 'olivia@kappa.test';
const RUBRIC = `/projects/${ACTIVE_PROJECT_ID}/rubric`;

const requests = recordRequests();
const patches = () => requests.to('PATCH', /^\/projects\/\d+\/criteria\/\d+$/);

async function openDialog(title: string, email = OWNER) {
  signInAs(email);
  const view = renderApp(RUBRIC);
  const list = await screen.findByRole('list', { name: 'Criteria' });
  await view.user.click(within(list).getByRole('button', { name: `Edit wording of ${title}` }));
  return { ...view, dialog: screen.getByRole('dialog', { name: `Edit wording of ${title}` }) };
}

describe('criterion wording dialog', () => {
  it('offers an owner of a published project a button for each criterion', async () => {
    signInAs(OWNER);
    const { container } = renderApp(RUBRIC);

    const list = await screen.findByRole('list', { name: 'Criteria' });
    expect(within(list).getAllByRole('button', { name: /^Edit wording of / })).toHaveLength(4);
    expect(screen.getByText(/the wording of a criterion still can/i)).toBeVisible();
    await expectNoAxeViolations(container);
  });

  it('changes a description with a PATCH that carries only the description', async () => {
    const { user, dialog } = await openDialog('Coverage');
    const title = within(dialog).getByRole('textbox', { name: 'Title' });
    const description = within(dialog).getByRole('textbox', { name: 'Description' });
    expect(title).toHaveFocus();
    expect(title).toHaveValue('Coverage');
    expect(description).toHaveValue('Does it include the main points?');
    await expectNoAxeViolations(document.body);

    await user.clear(description);
    await user.type(description, 'Does it include every main point of the article?');
    await user.click(within(dialog).getByRole('button', { name: 'Save wording' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()).toHaveLength(1);
    expect(patches()[0]?.path).toBe(`/projects/${ACTIVE_PROJECT_ID}/criteria/2`);
    expect(patches()[0]?.body).toEqual({
      description: 'Does it include every main point of the article?',
    });
    // The page shows the saved wording without loading the rubric again.
    expect(screen.getByRole('list', { name: 'Criteria' })).toHaveTextContent(
      'Does it include every main point of the article?',
    );
    expect(requests.to('GET', /criteria$/)).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Wording of “Coverage” saved.',
    );
    expect(screen.getByRole('button', { name: 'Edit wording of Coverage' })).toHaveFocus();
  });

  it('changes a title with a PATCH that carries only the title, and renames its button', async () => {
    const { user, dialog } = await openDialog('Fluency');
    const title = within(dialog).getByRole('textbox', { name: 'Title' });

    await user.clear(title);
    await user.type(title, 'Readability{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patches()[0]?.body).toEqual({ title: 'Readability' });
    expect(db.criteria.find(({ id }) => id === 3)).toMatchObject({
      title: 'Readability',
      key: 'fluency',
    });
    expect(await screen.findByRole('heading', { level: 3, name: /Readability/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit wording of Readability' })).toHaveFocus();
  });

  it('sends both fields when both changed, and nothing when neither did', async () => {
    const { user, dialog } = await openDialog('Accuracy');

    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), ' of facts');
    await user.type(within(dialog).getByRole('textbox', { name: 'Description' }), ' Check names.');
    await user.click(within(dialog).getByRole('button', { name: 'Save wording' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(patches()[0]?.body).toEqual({
      title: 'Accuracy of facts',
      description: `${db.criteria.find(({ id }) => id === 1)?.description ?? ''}`,
    });

    await user.click(screen.getByRole('button', { name: 'Edit wording of Accuracy of facts' }));
    await user.click(screen.getByRole('button', { name: 'Save wording' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(patches()).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Nothing to save',
    );
  });

  it('refuses an empty title before anything is sent', async () => {
    const { user, dialog } = await openDialog('Coverage');
    const title = within(dialog).getByRole('textbox', { name: 'Title' });

    await user.clear(title);
    await user.type(title, '   {Enter}');

    await waitFor(() => expect(title).toBeInvalid());
    expect(title).toHaveAccessibleDescription(/enter a title/i);
    expect(patches()).toEqual([]);
    await expectNoAxeViolations(document.body);
  });

  it('puts a 422 from the API on the field it names', async () => {
    server.use(
      http.patch('*/api/v1/projects/:pid/criteria/:cid', () =>
        HttpResponse.json(
          {
            error: {
              code: 'validation_failed',
              message: 'Some fields are invalid.',
              details: [{ field: 'description', issue: 'Must be at most 2000 characters.' }],
            },
          },
          { status: 422 },
        ),
      ),
    );
    const { user, dialog } = await openDialog('Coverage');
    const description = within(dialog).getByRole('textbox', { name: 'Description' });

    await user.type(description, ' More.');
    await user.click(within(dialog).getByRole('button', { name: 'Save wording' }));

    await waitFor(() => expect(description).toBeInvalid());
    expect(description).toHaveAccessibleDescription(/must be at most 2000 characters/i);
    expect(description).toHaveFocus();
    expect(description).toHaveValue('Does it include the main points? More.');
  });

  it('shows why saving failed and keeps the dialog open', async () => {
    server.use(http.patch('*/api/v1/projects/:pid/criteria/:cid', () => HttpResponse.error()));
    const { user, dialog } = await openDialog('Coverage');

    await user.type(within(dialog).getByRole('textbox', { name: 'Title' }), ' v2');
    await user.click(within(dialog).getByRole('button', { name: 'Save wording' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Could not reach the server.',
    );
    expect(within(dialog).getByRole('textbox', { name: 'Title' })).toHaveValue('Coverage v2');
  });

  it('is offered to an admin, who passes every owner check', async () => {
    const { dialog } = await openDialog('Coverage', 'admin@kappa.test');

    expect(within(dialog).getByRole('textbox', { name: 'Title' })).toHaveValue('Coverage');
  });

  it('is not offered to a reviewer, for whom the rubric stays read-only', async () => {
    signInAs('rita@kappa.test');
    renderApp(RUBRIC);

    await screen.findByRole('list', { name: 'Criteria' });
    expect(screen.queryByRole('button', { name: /edit wording/i })).not.toBeInTheDocument();
    expect(screen.getByText(/it can no longer be changed/i)).toBeVisible();
  });
});
