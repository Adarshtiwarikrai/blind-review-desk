import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../test/utils';
import { TOAST_DURATION_MS, ToastProvider, useToast } from './Toast';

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
});
