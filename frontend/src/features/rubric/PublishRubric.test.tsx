import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { DRAFT_PROJECT_ID } from '../../mocks/fixtures/projects';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const RUBRIC_URL = `/projects/${DRAFT_PROJECT_ID}/rubric`;

function saveCriterion() {
  db.criteria.push({
    id: 60,
    project_id: DRAFT_PROJECT_ID,
    position: 1,
    key: 'tone',
    title: 'Tone',
    description: '',
    kind: 'ordinal',
    scale_min: 1,
    scale_max: 5,
    labels: [],
    weight: 1,
    rationale_required: false,
  });
}

const draft = () => {
  const project = db.projects.find((candidate) => candidate.id === DRAFT_PROJECT_ID);
  if (!project) throw new Error('Missing draft project fixture');
  return project;
};

async function openRubric() {
  signInAs('olivia@kappa.test');
  const view = renderApp(RUBRIC_URL);
  await screen.findByRole('form', { name: 'Rubric' });
  return view;
}

describe('publishing', () => {
  it('publishes after confirmation and switches to the frozen rubric', async () => {
    saveCriterion();
    const { user } = await openRubric();

    const publish = screen.getByRole('button', { name: 'Publish project' });
    publish.focus();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Publish “Support reply tone”?' });
    expect(dialog).toHaveTextContent('The rubric with its 1 criterion will be frozen');
    await expectNoAxeViolations(document.body);
    expect(draft().status).toBe('draft');

    await user.tab();
    expect(within(dialog).getByRole('button', { name: 'Publish project' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(
      await screen.findByText(/the rubric was frozen when the project was published/i),
    ).toBeInTheDocument();
    expect(draft().status).toBe('active');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Rubric' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Rubric' })).toHaveFocus();
    expect(
      await within(screen.getByRole('region', { name: 'Notifications' })).findByText(
        '“Support reply tone” is published.',
      ),
    ).toBeInTheDocument();
  });

  it('is blocked, with the reason attached to the button, while edits are unsaved', async () => {
    saveCriterion();
    const { user } = await openRubric();
    const publish = screen.getByRole('button', { name: 'Publish project' });
    expect(publish).not.toHaveAttribute('aria-disabled');

    await user.type(screen.getByRole('textbox', { name: /^title/i }), ' of voice');

    expect(publish).toHaveAttribute('aria-disabled', 'true');
    expect(publish).toHaveAccessibleDescription('Save your changes before publishing.');
    await user.click(publish);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is blocked until the rubric has a saved criterion', async () => {
    const { user } = await openRubric();

    const publish = screen.getByRole('button', { name: 'Publish project' });
    expect(publish).toHaveAccessibleDescription(
      'Add and save at least one criterion before publishing.',
    );
    await user.click(publish);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(draft().status).toBe('draft');
  });

  it('shows a refusal from the server inside the dialog', async () => {
    saveCriterion();
    const { user } = await openRubric();
    // Someone else emptied the rubric after this page loaded it.
    db.criteria = db.criteria.filter((criterion) => criterion.project_id !== DRAFT_PROJECT_ID);

    await user.click(screen.getByRole('button', { name: 'Publish project' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Publish project' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Add at least one criterion before publishing.',
    );
    expect(draft().status).toBe('draft');
  });
});

describe('draft hint on the overview', () => {
  it('leads an owner from the overview to the rubric', async () => {
    signInAs('olivia@kappa.test');
    const { user, router } = renderApp(`/projects/${DRAFT_PROJECT_ID}`);

    await user.click(await screen.findByRole('link', { name: 'Define the rubric' }));

    await waitFor(() => expect(router.state.location.pathname).toBe(RUBRIC_URL));
    expect(screen.getByRole('heading', { level: 2, name: 'Rubric' })).toHaveFocus();
  });

  it('tells a reviewer that an owner has to publish first', async () => {
    signInAs('rita@kappa.test');
    renderApp(`/projects/${DRAFT_PROJECT_ID}`);

    expect(await screen.findByText(/an owner has to publish it first/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Define the rubric' })).not.toBeInTheDocument();
  });
});
