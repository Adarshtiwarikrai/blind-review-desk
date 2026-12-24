import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { recordRequests } from './testing/requests';
import {
  criterion,
  expectAccessible,
  installWorkspaceClock,
  openWorkspace,
} from './testing/workspace';

const requests = recordRequests();
installWorkspaceClock(requests);

const radio = (group: string, name: string) =>
  within(criterion(group)).getByRole('radio', { name });

const rationale = (group: string) =>
  screen.getByRole('textbox', { name: `Rationale for ${group}` });

function activeCriterion(): string | null {
  const card = document.querySelector('[data-active]');
  return card
    ? within(card as HTMLElement)
        .getByRole('radiogroup')
        .getAttribute('aria-labelledby')
    : null;
}

describe('workspace keyboard shortcuts', () => {
  it('sets the value of the current criterion with a digit and shows where focus is', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('4');

    expect(radio('Accuracy', '4')).toBeChecked();
    expect(radio('Accuracy', '4')).toHaveFocus();

    await user.keyboard('2');
    expect(radio('Accuracy', '2')).toBeChecked();
    expect(radio('Accuracy', '4')).not.toBeChecked();
  });

  it('chooses the n-th option, whatever the scale starts at, and ignores a digit past the scale', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('jjj');
    await user.keyboard('1');
    expect(radio('Overall verdict', 'Publish as is')).toBeChecked();

    await user.keyboard('3');
    expect(radio('Overall verdict', 'Reject')).toBeChecked();

    await user.keyboard('7');
    expect(radio('Overall verdict', 'Reject')).toBeChecked();
  });

  it('moves between criteria with j and k, and with the arrow keys, without changing a value', async () => {
    const { user } = await openWorkspace();
    const first = activeCriterion();

    await user.keyboard('j');
    expect(radio('Coverage', '1 Poor')).toHaveFocus();
    expect(activeCriterion()).not.toBe(first);

    await user.keyboard('{ArrowDown}');
    expect(radio('Fluency', '1 Poor')).toHaveFocus();

    await user.keyboard('k');
    expect(radio('Coverage', '1 Poor')).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(radio('Accuracy', '1 Poor')).toHaveFocus();
    expect(activeCriterion()).toBe(first);
    expect(screen.getByText('0 of 4 scored')).toBeInTheDocument();
  });

  it('returns to the chosen value of a criterion, and stops at the last one', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('3jjjjj');
    expect(radio('Overall verdict', 'Publish as is')).toHaveFocus();
    await user.keyboard('kkk');

    expect(radio('Accuracy', '3')).toHaveFocus();
  });

  it('follows focus: a digit acts on the criterion the reviewer tabbed into', async () => {
    const { user } = await openWorkspace();

    rationale('Fluency').focus();
    await user.keyboard('{Escape}');
    await user.keyboard('5');

    expect(radio('Fluency', '5 Excellent')).toBeChecked();
    expect(screen.getByText('1 of 4 scored')).toBeInTheDocument();
  });

  it('focuses the rationale of the current criterion with r, without typing the letter', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('jr');

    expect(rationale('Coverage')).toHaveFocus();
    expect(rationale('Coverage')).toHaveValue('');
  });

  it('does nothing while focus is in a textarea; Esc leaves it and the keys work again', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('jr');
    await user.keyboard('1 jk rs ? 9{ArrowDown}');

    expect(rationale('Coverage')).toHaveFocus();
    expect(rationale('Coverage')).toHaveValue('1 jk rs ? 9');
    expect(screen.queryAllByRole('radio', { checked: true })).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(requests.to('POST', /release$/)).toEqual([]);

    await user.keyboard('{Escape}');
    expect(radio('Coverage', '1 Poor')).toHaveFocus();
    expect(rationale('Coverage')).toHaveValue('1 jk rs ? 9');

    await user.keyboard('3');
    expect(radio('Coverage', '3')).toBeChecked();
    await user.keyboard('j');
    expect(radio('Fluency', '1 Poor')).toHaveFocus();
  });

  it('is off in the overall comment too, and Esc returns to the current criterion', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('j');

    const comment = screen.getByRole('textbox', { name: 'Overall comment' });
    comment.focus();
    await user.keyboard('2 rjs');
    expect(comment).toHaveValue('2 rjs');

    await user.keyboard('{Escape}');
    expect(radio('Coverage', '1 Poor')).toHaveFocus();
  });

  it('leaves key combinations to the browser', async () => {
    const { user } = await openWorkspace();

    await user.keyboard('{Control>}3s{/Control}{Alt>}j{/Alt}{Meta>}r{/Meta}');

    expect(screen.queryAllByRole('radio', { checked: true })).toEqual([]);
    expect(screen.getByRole('heading', { level: 2, name: /^Item/ })).toBeInTheDocument();
    expect(document.activeElement?.tagName).not.toBe('TEXTAREA');
  });

  it('lets Up and Down scroll the item pane when it has focus', async () => {
    const { user } = await openWorkspace();
    const first = activeCriterion();

    screen.getByRole('region', { name: 'Item under review' }).focus();
    await user.keyboard('{ArrowDown}');

    expect(screen.getByRole('region', { name: 'Item under review' })).toHaveFocus();
    expect(activeCriterion()).toBe(first);
  });
});

describe('shortcut help', () => {
  it('opens with ?, lists the keys, ignores them while open and returns focus on Esc', async () => {
    const { user } = await openWorkspace();
    await user.keyboard('2');

    await user.keyboard('?');
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    const rows = within(dialog).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toContain('j ↓Next criterion');
    expect(within(dialog).getByRole('rowheader', { name: '?' })).toBeInTheDocument();

    await user.keyboard('5j');
    expect(radio('Accuracy', '2')).toBeChecked();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(radio('Accuracy', '2')).toHaveFocus();
  });

  it('opens from its button as well, with no accessibility violations', async () => {
    const { user } = await openWorkspace();

    await user.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));

    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' })).toHaveFocus();
    await expectAccessible(document.body);
  });
});
