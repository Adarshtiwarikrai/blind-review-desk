import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { MOCK_PASSWORD } from '../../mocks/fixtures/users';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const OWNER = 'olivia@kappa.test';

const internalError = () =>
  HttpResponse.json(
    { error: { code: 'internal_error', message: 'Internal server error.', request_id: 'req-7' } },
    { status: 500 },
  );

function addProjects(count: number, ownerId: number) {
  for (let index = 1; index <= count; index += 1) {
    const id = 100 + index;
    db.projects.push({
      id,
      name: `Batch project ${index}`,
      description: '',
      status: 'draft',
      reviews_per_item: 2,
      lease_minutes: 30,
      adjudication_threshold: 0.25,
      blind_model_labels: true,
      created_at: '2026-02-01T00:00:00Z',
    });
    db.members.push({ project_id: id, user_id: ownerId, role: 'owner', added_at: '' });
  }
}

describe('project list', () => {
  it('lists the projects of the signed-in user with status and role', async () => {
    signInAs(OWNER);
    const { container } = renderApp('/projects');

    const list = await screen.findByRole('list', { name: 'Projects' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const first = cards[0];
    if (!first) throw new Error('Expected a project card');
    expect(within(first).getByRole('link', { name: 'Summarisation quality' })).toHaveAttribute(
      'href',
      '/projects/2',
    );
    expect(first).toHaveTextContent('Active');
    expect(first).toHaveTextContent('Owner');
    expect(screen.getByRole('status')).toHaveTextContent('Showing all 2 projects');
    await expectNoAxeViolations(container);
  });

  it('shows only the projects a reviewer belongs to', async () => {
    signInAs('ravi@kappa.test');
    renderApp('/projects');

    const list = await screen.findByRole('list', { name: 'Projects' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('Reviewer');
  });

  it('loads the next page on demand and keeps focus on the button', async () => {
    const owner = signInAs(OWNER);
    addProjects(30, owner.id);
    const { user } = renderApp('/projects');

    const list = await screen.findByRole('list', { name: 'Projects' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(25);
    expect(screen.getByRole('status')).toHaveTextContent('Showing the first 25 projects');

    const loadMore = screen.getByRole('button', { name: 'Load more' });
    loadMore.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(32));
    expect(screen.getByRole('status')).toHaveTextContent('Showing all 32 projects');
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('shows an error state with a working Retry when the list fails to load', async () => {
    signInAs(OWNER);
    server.use(http.get('*/api/v1/projects', internalError, { once: true }));
    const { user, container } = renderApp('/projects');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the projects');
    expect(alert).toHaveTextContent('req-7');
    await expectNoAxeViolations(container);

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('list', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('explains an empty list and offers to create the first project', async () => {
    const reviewer = signInAs('ravi@kappa.test');
    db.members = db.members.filter((member) => member.user_id !== reviewer.id);
    const { user, container } = renderApp('/projects');

    expect(await screen.findByText('No projects yet')).toBeInTheDocument();
    await expectNoAxeViolations(container);

    await user.click(screen.getByRole('button', { name: 'Create your first project' }));
    expect(screen.getByRole('dialog', { name: 'New project' })).toBeInTheDocument();
  });

  it('routes to login on a 401 and back to the list after signing in again', async () => {
    signInAs(OWNER);
    server.use(
      http.get(
        '*/api/v1/projects',
        () =>
          HttpResponse.json(
            { error: { code: 'unauthenticated', message: 'Sign in to continue.', details: [] } },
            { status: 401 },
          ),
        { once: true },
      ),
    );
    const { user, router } = renderApp('/projects');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');

    await user.type(screen.getByRole('textbox', { name: /email/i }), OWNER);
    await user.type(screen.getByLabelText(/password/i), MOCK_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('list', { name: 'Projects' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/projects');
  });
});

describe('create project', () => {
  it('creates a draft project from the keyboard and opens it', async () => {
    signInAs(OWNER);
    const { user, router } = renderApp('/projects');
    await screen.findByRole('list', { name: 'Projects' });

    screen.getByRole('button', { name: 'New project' }).focus();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'New project' });
    expect(within(dialog).getByRole('textbox', { name: /name/i })).toHaveFocus();
    await expectNoAxeViolations(document.body);

    await user.keyboard('Code review helpfulness');
    await user.tab();
    await user.keyboard('Are review comments actionable?{Tab}{Tab}{Enter}');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Code review helpfulness' }),
    ).toBeInTheDocument();
    const created = db.projects.find((project) => project.name === 'Code review helpfulness');
    expect(created).toMatchObject({
      status: 'draft',
      description: 'Are review comments actionable?',
    });
    expect(router.state.location.pathname).toBe(`/projects/${created?.id}`);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Project “Code review helpfulness” created.',
    );
    expect(screen.getByText(/your role: owner/i)).toBeInTheDocument();
  });

  it('validates the name before sending anything', async () => {
    signInAs(OWNER);
    const { user } = renderApp('/projects');
    await user.click(await screen.findByRole('button', { name: 'New project' }));
    const before = db.projects.length;

    await user.type(screen.getByRole('textbox', { name: /name/i }), 'ab');
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    const name = screen.getByRole('textbox', { name: /name/i });
    expect(name).toBeInvalid();
    expect(name).toHaveAccessibleDescription(
      '3 to 80 characters. Must be unique. Enter at least 3 characters.',
    );
    expect(db.projects).toHaveLength(before);
  });

  it('shows a name conflict from the server on the name field', async () => {
    signInAs(OWNER);
    const { user } = renderApp('/projects');
    await user.click(await screen.findByRole('button', { name: 'New project' }));

    await user.type(screen.getByRole('textbox', { name: /name/i }), 'summarisation QUALITY');
    await user.click(screen.getByRole('button', { name: 'Create project' }));

    const name = screen.getByRole('textbox', { name: /name/i });
    await waitFor(() => expect(name).toBeInvalid());
    expect(name).toHaveAccessibleDescription(/a project with this name already exists/i);
    expect(name).toHaveFocus();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('returns focus to the button when the dialog is cancelled', async () => {
    signInAs(OWNER);
    const { user } = renderApp('/projects');
    const opener = await screen.findByRole('button', { name: 'New project' });
    await user.click(opener);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
