import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const OWNER = 'olivia@kappa.test';

/** Record the JSON bodies of PATCH requests while letting the mock API answer them. */
function recordPatches(): unknown[] {
  const bodies: unknown[] = [];
  server.use(
    http.patch('*/api/v1/projects/:pid', async ({ request }) => {
      bodies.push(await request.clone().json());
    }),
  );
  return bodies;
}

const project = (id: number) => {
  const found = db.projects.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`Missing fixture project ${id}`);
  return found;
};

describe('project settings', () => {
  it('saves edited settings of a draft project and confirms it', async () => {
    signInAs(OWNER);
    const bodies = recordPatches();
    const { user, container } = renderApp(`/projects/${DRAFT_PROJECT_ID}/settings`);

    const form = await screen.findByRole('form', { name: 'Project settings' });
    await expectNoAxeViolations(container);

    const name = within(form).getByRole('textbox', { name: /name/i });
    await user.clear(name);
    await user.type(name, 'Support reply quality');
    const reviews = within(form).getByRole('spinbutton', { name: /reviews per item/i });
    await user.clear(reviews);
    await user.type(reviews, '3');
    await user.click(within(form).getByRole('checkbox', { name: /hide model labels/i }));
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Support reply quality' }),
    ).toBeInTheDocument();
    expect(bodies).toEqual([
      {
        name: 'Support reply quality',
        description: 'Are the assistant replies polite, clear and on brand?',
        reviews_per_item: 3,
        lease_minutes: 30,
        adjudication_threshold: 0.25,
        blind_model_labels: false,
      },
    ]);
    expect(screen.getByRole('region', { name: 'Notifications' })).toHaveTextContent(
      'Settings saved.',
    );
  });

  it('rejects out-of-range values in the form and sends nothing', async () => {
    signInAs(OWNER);
    const bodies = recordPatches();
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/settings`);
    const form = await screen.findByRole('form', { name: 'Project settings' });

    const lease = within(form).getByRole('spinbutton', { name: /lease/i });
    await user.clear(lease);
    await user.type(lease, '3');
    const threshold = within(form).getByRole('spinbutton', { name: /adjudication threshold/i });
    await user.clear(threshold);
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    expect(lease).toBeInvalid();
    expect(lease).toHaveAccessibleDescription(/enter a number from 5 to 240\./i);
    expect(threshold).toHaveAccessibleDescription(/enter a number from 0 to 1\./i);
    expect(lease).toHaveFocus();
    expect(bodies).toEqual([]);
  });

  it('refuses a threshold with more decimals than the API stores, and accepts three (M1-D6)', async () => {
    signInAs(OWNER);
    const bodies = recordPatches();
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/settings`);
    const form = await screen.findByRole('form', { name: 'Project settings' });
    const threshold = within(form).getByRole('spinbutton', { name: /adjudication threshold/i });

    await user.clear(threshold);
    await user.type(threshold, '0.1234');
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    expect(threshold).toBeInvalid();
    expect(threshold).toHaveAccessibleDescription(/enter at most 3 decimals\./i);
    expect(bodies).toEqual([]);

    await user.clear(threshold);
    await user.type(threshold, '0.125');
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ adjudication_threshold: 0.125 });
  });

  it('locks reviews per item after publishing and leaves it out of the request', async () => {
    signInAs(OWNER);
    const bodies = recordPatches();
    const { user } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/settings`);
    const form = await screen.findByRole('form', { name: 'Project settings' });

    const reviews = within(form).getByRole('spinbutton', { name: /reviews per item/i });
    expect(reviews).toBeDisabled();
    expect(reviews).toHaveAccessibleDescription('Fixed since the project was published.');

    const lease = within(form).getByRole('spinbutton', { name: /lease/i });
    await user.clear(lease);
    await user.type(lease, '45');
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    await waitFor(() => expect(project(ACTIVE_PROJECT_ID).lease_minutes).toBe(45));
    expect(bodies[0]).not.toHaveProperty('reviews_per_item');
  });

  it('shows a name conflict from the server on the name field', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${DRAFT_PROJECT_ID}/settings`);
    const form = await screen.findByRole('form', { name: 'Project settings' });

    const name = within(form).getByRole('textbox', { name: /name/i });
    await user.clear(name);
    await user.type(name, 'Summarisation quality');
    await user.click(within(form).getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(name).toHaveAccessibleDescription(/a project with this name already exists/i),
    );
    expect(name).toHaveFocus();
    expect(project(DRAFT_PROJECT_ID).name).toBe('Support reply tone');
  });

  it('archives an active project only after confirmation', async () => {
    signInAs(OWNER);
    const { user } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/settings`);

    const archive = await screen.findByRole('button', { name: 'Archive project' });
    await user.click(archive);
    const dialog = screen.getByRole('dialog', { name: 'Archive “Summarisation quality”?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(project(ACTIVE_PROJECT_ID).status).toBe('active');
    expect(archive).toHaveFocus();

    await user.click(archive);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive project' }),
    );

    expect(await screen.findByText(/this project is archived/i)).toBeInTheDocument();
    expect(project(ACTIVE_PROJECT_ID).status).toBe('archived');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive project' })).not.toBeInTheDocument();
  });

  it('shows the settings of an archived project read-only, with nothing to save', async () => {
    signInAs(OWNER);
    project(ACTIVE_PROJECT_ID).status = 'archived';
    const bodies = recordPatches();
    const { user, container } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/settings`);

    const form = await screen.findByRole('form', { name: 'Project settings' });
    expect(screen.getByText(/this project is archived and read-only/i)).toBeVisible();
    const name = within(form).getByRole('textbox', { name: /name/i });
    expect(name).toHaveValue('Summarisation quality');
    for (const control of [
      name,
      within(form).getByRole('textbox', { name: /description/i }),
      ...within(form).getAllByRole('spinbutton'),
      within(form).getByRole('checkbox'),
    ]) {
      expect(control).toBeDisabled();
    }
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive project' })).not.toBeInTheDocument();
    // Enter in a form without a submit button must not send anything either.
    await user.type(name, '{Enter}');
    expect(bodies).toHaveLength(0);
    await expectNoAxeViolations(container);
  });

  it('hides the section from reviewers and explains a direct visit', async () => {
    signInAs('rita@kappa.test');
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/settings`);

    expect(
      await screen.findByText('Only owners of this project can use this section.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    const projectNav = screen.getByRole('navigation', { name: 'Project' });
    expect(within(projectNav).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
  });
});
