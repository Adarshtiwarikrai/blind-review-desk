import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { db, signInAs } from '../../mocks/fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../../mocks/fixtures/projects';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

const OWNER = 'olivia@kappa.test';
const RUBRIC_URL = `/projects/${DRAFT_PROJECT_ID}/rubric`;

/** Record the bodies of PUT /criteria while letting the mock API answer. */
function recordSaves(): unknown[] {
  const bodies: unknown[] = [];
  server.use(
    http.put('*/api/v1/projects/:pid/criteria', async ({ request }) => {
      bodies.push(await request.clone().json());
    }),
  );
  return bodies;
}

/** Give the draft project a saved rubric of three ordinal criteria: Alpha, Beta, Gamma. */
function seedDraftRubric() {
  ['alpha', 'beta', 'gamma'].forEach((key, index) => {
    db.criteria.push({
      id: 50 + index,
      project_id: DRAFT_PROJECT_ID,
      position: index + 1,
      key,
      title: key.charAt(0).toUpperCase() + key.slice(1),
      description: '',
      kind: 'ordinal',
      scale_min: 1,
      scale_max: 5,
      labels: [],
      weight: 1,
      rationale_required: false,
    });
  });
}

const ordinal = (key: string, title: string, overrides: Record<string, unknown> = {}) => ({
  key,
  title,
  description: '',
  kind: 'ordinal',
  scale_min: 1,
  scale_max: 5,
  labels: [],
  weight: 1,
  rationale_required: false,
  ...overrides,
});

async function openEditor(url = RUBRIC_URL) {
  signInAs(OWNER);
  const view = renderApp(url);
  const form = await screen.findByRole('form', { name: 'Rubric' });
  return { ...view, form };
}

/** Titles of the criteria in the order they are shown. */
function order(): string[] {
  return screen
    .getAllByRole('textbox', { name: /^title/i })
    .map((input) => (input as HTMLInputElement).value);
}

const card = (name: RegExp) => screen.getByRole('region', { name });

/** Press Tab until `element` has focus, as a keyboard user would. */
async function tabTo(user: UserEvent, element: HTMLElement) {
  for (let presses = 0; presses < 60 && document.activeElement !== element; presses += 1) {
    await user.tab();
  }
  expect(element).toHaveFocus();
}

/** The elements an input is described by, resolved through aria-describedby. */
function describedBy(input: HTMLElement): HTMLElement[] {
  return (input.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => {
      const element = document.getElementById(id);
      if (!element) throw new Error(`aria-describedby points at a missing element: ${id}`);
      return element;
    });
}

describe('rubric builder', () => {
  it('builds and saves a three-criterion rubric with the keyboard', async () => {
    const saves = recordSaves();
    const { user, form } = await openEditor();
    expect(within(form).getByText('No criteria yet')).toBeInTheDocument();
    const add = within(form).getByRole('button', { name: 'Add criterion' });

    await tabTo(user, add);
    await user.keyboard('{Enter}');
    expect(within(card(/^Criterion 1/)).getByRole('textbox', { name: /^title/i })).toHaveFocus();
    await user.keyboard('Accuracy{Tab}accuracy');

    await tabTo(user, add);
    await user.keyboard('{Enter}');
    await user.keyboard('Coverage{Tab}coverage');
    await tabTo(
      user,
      within(card(/^Criterion 2/)).getByRole('checkbox', { name: /must write a rationale/i }),
    );
    await user.keyboard(' ');

    await tabTo(user, add);
    await user.keyboard('{Enter}');
    await user.keyboard('Verdict{Tab}verdict');
    const third = card(/^Criterion 3 Verdict/);
    await user.selectOptions(within(third).getByRole('combobox', { name: /scale type/i }), [
      'nominal',
    ]);
    await tabTo(user, within(third).getByRole('textbox', { name: /category 1/i }));
    await user.keyboard('Yes{Tab}No{Enter}');

    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      criteria: [
        ordinal('accuracy', 'Accuracy'),
        ordinal('coverage', 'Coverage', { rationale_required: true }),
        ordinal('verdict', 'Verdict', {
          kind: 'nominal',
          scale_min: 0,
          scale_max: 1,
          labels: [
            { value: 0, label: 'Yes' },
            { value: 1, label: 'No' },
          ],
        }),
      ],
    });
    expect(
      await within(screen.getByRole('region', { name: 'Notifications' })).findByText(
        /rubric saved/i,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    expect(db.criteria.filter((c) => c.project_id === DRAFT_PROJECT_ID)).toHaveLength(3);
    // Saving re-creates the inputs; focus must stay where the user pressed Enter.
    expect(
      within(card(/^Criterion 3 Verdict/)).getByRole('textbox', { name: /category 2/i }),
    ).toHaveFocus();
  });

  it('loads the saved rubric into the editor without accessibility violations', async () => {
    seedDraftRubric();
    const { container } = await openEditor();

    expect(order()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(within(card(/^Criterion 2 Beta/)).getByRole('textbox', { name: /^key/i })).toHaveValue(
      'beta',
    );
    expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('shows a duplicate key on its field, tied by aria-describedby, and sends nothing', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();
    const key = within(card(/^Criterion 2 Beta/)).getByRole('textbox', { name: /^key/i });

    await user.clear(key);
    await user.type(key, 'alpha');
    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));

    expect(key).toBeInvalid();
    expect(describedBy(key).map((element) => element.textContent)).toContain(
      'Key “alpha” is already used by criterion 1. Keys must be unique.',
    );
    expect(key).toHaveFocus();
    expect(within(form).getByRole('alert')).toHaveTextContent('The rubric was not saved.');
    expect(saves).toEqual([]);
  });

  it('shows a scale whose highest value is not above the lowest on its field and sends nothing', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();
    const highest = within(card(/^Criterion 1 Alpha/)).getByRole('spinbutton', {
      name: /highest value/i,
    });

    await user.clear(highest);
    await user.type(highest, '1');
    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));

    expect(highest).toBeInvalid();
    expect(describedBy(highest).map((element) => element.textContent)).toContain(
      'The highest value must be greater than the lowest value.',
    );
    expect(saves).toEqual([]);

    await user.clear(highest);
    await user.type(highest, '3');
    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(highest).not.toBeInvalid();
  });

  it('reorders with the Move buttons, keeps focus on the button and announces the move', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();

    const moveUp = within(card(/^Criterion 2 Beta/)).getByRole('button', { name: 'Move Beta up' });
    moveUp.focus();
    await user.keyboard('{Enter}');

    expect(order()).toEqual(['Beta', 'Alpha', 'Gamma']);
    const moved = within(card(/^Criterion 1 Beta/)).getByRole('button', { name: 'Move Beta up' });
    expect(moved).toHaveFocus();
    expect(moved).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Beta moved to position 1 of 3.')).toHaveAttribute('role', 'status');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();

    // Already first: another press changes nothing.
    await user.keyboard('{Enter}');
    expect(order()).toEqual(['Beta', 'Alpha', 'Gamma']);

    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({
      criteria: [ordinal('beta', 'Beta'), ordinal('alpha', 'Alpha'), ordinal('gamma', 'Gamma')],
    });
  });

  it('reorders with Alt+ArrowDown and Alt+ArrowUp from inside a criterion', async () => {
    seedDraftRubric();
    const { user } = await openEditor();
    const title = within(card(/^Criterion 1 Alpha/)).getByRole('textbox', { name: /^title/i });
    title.focus();

    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(order()).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(document.activeElement).toHaveValue('Alpha');
    expect(document.activeElement).toHaveAccessibleName(/^title/i);

    await user.keyboard('{Alt>}{ArrowDown}{ArrowDown}{/Alt}');
    expect(order()).toEqual(['Beta', 'Gamma', 'Alpha']);
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent(
      'Alpha moved to position 3 of 3.',
    );

    await user.keyboard('{Alt>}{ArrowUp}{ArrowUp}{/Alt}');
    expect(order()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(document.activeElement).toHaveValue('Alpha');

    // A plain arrow key is left to the field.
    await user.keyboard('{ArrowDown}');
    expect(order()).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('removes a criterion and moves focus to its neighbour', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();

    await user.click(
      within(card(/^Criterion 2 Beta/)).getByRole('button', { name: 'Remove Beta' }),
    );

    expect(order()).toEqual(['Alpha', 'Gamma']);
    expect(screen.getByRole('button', { name: 'Remove Gamma' })).toHaveFocus();
    expect(screen.getByText('Beta removed. 2 criteria remain.')).toBeInTheDocument();

    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toEqual({ criteria: [ordinal('alpha', 'Alpha'), ordinal('gamma', 'Gamma')] });
  });

  it('edits ordinal labels and nominal categories', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();

    const alpha = card(/^Criterion 1 Alpha/);
    await user.type(within(alpha).getByRole('textbox', { name: 'Label for 1' }), 'Poor');
    await user.type(within(alpha).getByRole('textbox', { name: 'Label for 5' }), 'Excellent');

    const beta = card(/^Criterion 2 Beta/);
    await user.selectOptions(
      within(beta).getByRole('combobox', { name: /scale type/i }),
      'nominal',
    );
    expect(within(beta).queryByRole('spinbutton', { name: /lowest value/i })).toBeNull();
    expect(within(beta).getByRole('button', { name: 'Remove category 1' })).toBeDisabled();
    await user.type(within(beta).getByRole('textbox', { name: /category 1/i }), 'Pass');
    await user.click(within(beta).getByRole('button', { name: 'Add category' }));
    expect(within(beta).getByRole('textbox', { name: /category 3/i })).toHaveFocus();
    await user.keyboard('Fail');
    await user.click(within(beta).getByRole('button', { name: 'Remove category 2' }));
    expect(within(beta).getAllByRole('textbox', { name: /^category/i })).toHaveLength(2);
    expect(within(beta).getByRole('textbox', { name: /category 2/i })).toHaveFocus();

    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({
      criteria: [
        {
          key: 'alpha',
          labels: [
            { value: 1, label: 'Poor' },
            { value: 5, label: 'Excellent' },
          ],
        },
        {
          key: 'beta',
          kind: 'nominal',
          scale_min: 0,
          scale_max: 1,
          labels: [
            { value: 0, label: 'Pass' },
            { value: 1, label: 'Fail' },
          ],
        },
        { key: 'gamma' },
      ],
    });
  });

  it('requires a label for every nominal category', async () => {
    seedDraftRubric();
    const saves = recordSaves();
    const { user, form } = await openEditor();
    const beta = card(/^Criterion 2 Beta/);

    await user.selectOptions(
      within(beta).getByRole('combobox', { name: /scale type/i }),
      'nominal',
    );
    await user.type(within(beta).getByRole('textbox', { name: /category 1/i }), 'Pass');
    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));

    const second = within(beta).getByRole('textbox', { name: /category 2/i });
    expect(second).toBeInvalid();
    expect(second).toHaveAccessibleDescription('Enter a label.');
    expect(saves).toEqual([]);
  });

  it('puts validation details from the server on the fields they name', async () => {
    seedDraftRubric();
    server.use(
      http.put('*/api/v1/projects/:pid/criteria', () =>
        HttpResponse.json(
          {
            error: {
              code: 'validation_failed',
              message: 'Some fields are invalid.',
              details: [
                { field: 'criteria.1.title', issue: 'This title is reserved.' },
                { field: 'criteria.2.weight', issue: 'Weights must add up to 3.' },
              ],
            },
          },
          { status: 422 },
        ),
      ),
    );
    const { user, form } = await openEditor();

    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));

    const title = within(card(/^Criterion 2 Beta/)).getByRole('textbox', { name: /^title/i });
    await waitFor(() => expect(title).toHaveAccessibleDescription('This title is reserved.'));
    expect(title).toHaveFocus();
    expect(
      within(card(/^Criterion 3 Gamma/)).getByRole('spinbutton', { name: /weight/i }),
    ).toHaveAccessibleDescription(/weights must add up to 3\./i);
  });

  it('reports a failed save and keeps the edits', async () => {
    seedDraftRubric();
    server.use(http.put('*/api/v1/projects/:pid/criteria', () => HttpResponse.error()));
    const { user, form } = await openEditor();
    const title = within(card(/^Criterion 1 Alpha/)).getByRole('textbox', { name: /^title/i });

    await user.type(title, ' v2');
    await user.click(within(form).getByRole('button', { name: 'Save rubric' }));

    expect(await within(form).findByRole('alert')).toHaveTextContent(/could not reach the server/i);
    expect(title).toHaveValue('Alpha v2');
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });
});

describe('rubric, read-only', () => {
  it('shows the frozen rubric of a published project, with nothing to type into', async () => {
    signInAs(OWNER);
    const { container } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/rubric`);

    const list = await screen.findByRole('list', { name: 'Criteria' });
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(4);
    expect(screen.getByText(/the rubric was frozen when the project was published/i)).toBeVisible();
    expect(list).toHaveTextContent('Ordinal scale, 1 to 5');
    expect(list).toHaveTextContent('Nominal, 3 categories');
    expect(
      within(screen.getByRole('list', { name: 'Labels of Overall verdict' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(3);
    expect(list).toHaveTextContent('Rationale required');
    expect(screen.queryByRole('form', { name: 'Rubric' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('offers no wording edits once the project is archived', async () => {
    signInAs(OWNER);
    const archived = db.projects.find((project) => project.id === ACTIVE_PROJECT_ID);
    if (!archived) throw new Error('Missing the active fixture project');
    archived.status = 'archived';
    renderApp(`/projects/${ACTIVE_PROJECT_ID}/rubric`);

    const list = await screen.findByRole('list', { name: 'Criteria' });
    expect(within(list).getAllByRole('heading', { level: 3 })).toHaveLength(4);
    expect(
      screen.getByText('This project is archived. Its rubric can no longer be changed.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /edit wording/i })).not.toBeInTheDocument();
  });

  it('is read-only for a reviewer while the project is still a draft', async () => {
    seedDraftRubric();
    signInAs('rita@kappa.test');
    renderApp(RUBRIC_URL);

    expect(await screen.findByRole('list', { name: 'Criteria' })).toBeInTheDocument();
    expect(screen.getByText('Only owners of this project can edit the rubric.')).toBeVisible();
    expect(screen.queryByRole('form', { name: 'Rubric' })).not.toBeInTheDocument();
  });

  it('offers a retry when the rubric fails to load', async () => {
    signInAs(OWNER);
    server.use(
      http.get('*/api/v1/projects/:pid/criteria', () => HttpResponse.error(), { once: true }),
    );
    const { user } = renderApp(`/projects/${ACTIVE_PROJECT_ID}/rubric`);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the rubric');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('list', { name: 'Criteria' })).toBeInTheDocument();
  });
});
