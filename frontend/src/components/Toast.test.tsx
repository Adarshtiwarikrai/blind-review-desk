import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../test/utils';
import { Dialog } from './Dialog';
import { MAX_TOASTS, TOAST_DURATION_MS, ToastProvider, useToast } from './Toast';

function Trigger({ tone }: { tone: 'success' | 'error' }) {
  const showToast = useToast();
  return (
    <button type="button" onClick={() => showToast({ tone, message: 'Project created.' })}>
      Create
    </button>
  );
}

afterEach(() => vi.useRealTimers());

describe('Toast', () => {
  it('adds the message to a polite live region that exists before the message does', async () => {
    const { container } = render(
      <ToastProvider>
        <Trigger tone="success" />
      </ToastProvider>,
    );
    const region = screen.getByRole('region', { name: 'Notifications' });
    const live = within(region).getByRole('list');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toBeEmptyDOMElement();

    const trigger = screen.getByRole('button', { name: 'Create' });
    trigger.focus();
    fireEvent.click(trigger);

    expect(within(live).getByText('Project created.')).toBeInTheDocument();
    expect(trigger).toHaveFocus();
    await expectNoAxeViolations(container);
  });

  it('removes a success message by itself after a while', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger tone="success" />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByText('Project created.')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(TOAST_DURATION_MS);
    });
    expect(screen.queryByText('Project created.')).not.toBeInTheDocument();
  });

  it('keeps an error until it is dismissed', () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Trigger tone="error" />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    act(() => {
      vi.advanceTimersByTime(TOAST_DURATION_MS * 3);
    });
    expect(screen.getByText('Project created.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Project created.')).not.toBeInTheDocument();
  });

  describe('an error that stays must not get in the way (QA defect D8)', () => {
    function Notify({ message = 'Could not remove the member.' }: { message?: string }) {
      const showToast = useToast();
      return (
        <button type="button" onClick={() => showToast({ tone: 'error', message })}>
          Fail
        </button>
      );
    }

    function Numbered() {
      const showToast = useToast();
      let count = 0;
      return (
        <button
          type="button"
          onClick={() => showToast({ tone: 'error', message: `Problem ${++count}.` })}
        >
          Fail
        </button>
      );
    }

    const inset = () => document.documentElement.style.getPropertyValue('--toast-inset');

    it('is dismissed with Escape from anywhere on the page, newest first', () => {
      render(
        <ToastProvider>
          <Numbered />
        </ToastProvider>,
      );
      const trigger = screen.getByRole('button', { name: 'Fail' });
      fireEvent.click(trigger);
      fireEvent.click(trigger);
      trigger.focus();

      const dismissButtons = screen.getAllByRole('button', { name: 'Dismiss notification' });
      expect(dismissButtons[0]).not.toHaveAttribute('aria-keyshortcuts');
      expect(dismissButtons[1]).toHaveAttribute('aria-keyshortcuts', 'Escape');

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByText('Problem 2.')).not.toBeInTheDocument();
      expect(screen.getByText('Problem 1.')).toBeInTheDocument();

      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByText('Problem 1.')).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

    it('leaves Escape to an open dialog', () => {
      const onClose = vi.fn();
      render(
        <ToastProvider>
          <Notify />
          <Dialog open title="Remove member" onClose={onClose}>
            <p>Are you sure?</p>
          </Dialog>
        </ToastProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Fail', hidden: true }));

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Could not remove the member.')).toBeInTheDocument();
    });

    it('keeps room under the page while shown, and gives it back afterwards', () => {
      const { unmount } = render(
        <ToastProvider>
          <Notify />
        </ToastProvider>,
      );
      expect(inset()).toBe('');

      fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
      expect(inset()).toMatch(/^\d+px$/);

      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
      expect(inset()).toBe('');

      fireEvent.click(screen.getByRole('button', { name: 'Fail' }));
      unmount();
      expect(inset()).toBe('');
    });

    it('shows a repeated message once', () => {
      render(
        <ToastProvider>
          <Notify />
        </ToastProvider>,
      );
      const trigger = screen.getByRole('button', { name: 'Fail' });

      fireEvent.click(trigger);
      fireEvent.click(trigger);
      fireEvent.click(trigger);

      expect(screen.getAllByText('Could not remove the member.')).toHaveLength(1);
    });

    it(`shows at most ${MAX_TOASTS} at once, dropping the oldest`, () => {
      render(
        <ToastProvider>
          <Numbered />
        </ToastProvider>,
      );
      const trigger = screen.getByRole('button', { name: 'Fail' });
      for (let index = 0; index < MAX_TOASTS + 2; index += 1) fireEvent.click(trigger);

      const shown = within(screen.getByRole('region', { name: 'Notifications' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
      expect(shown).toEqual(['Error: Problem 3.', 'Error: Problem 4.', 'Error: Problem 5.']);
    });
  });
});
