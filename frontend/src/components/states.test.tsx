import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { ApiError } from '../api/errors';
import { expectNoAxeViolations } from '../test/utils';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';
import { LoadingState } from './LoadingState';

describe('EmptyState', () => {
  it('shows the explanation and the action', async () => {
    const { container } = render(
      <EmptyState
        title="No projects yet"
        description="Create one to start reviewing."
        action={<Button>New project</Button>}
      />,
    );

    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New project' })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('ErrorState', () => {
  it('announces the API message, shows the request id and retries', async () => {
    const onRetry = vi.fn();
    const error = new ApiError({
      status: 500,
      code: 'internal_error',
      message: 'Internal server error.',
      requestId: 'req-42',
    });
    const { container } = render(
      <ErrorState title="Could not load the projects" error={error} onRetry={onRetry} />,
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load the projects');
    expect(alert).toHaveTextContent('Internal server error.');
    expect(alert).toHaveTextContent('req-42');

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    await expectNoAxeViolations(container);
  });

  it('does not leak the text of an unexpected error', () => {
    render(<ErrorState title="Could not load the projects" error={new TypeError('x is null')} />);

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Try again.');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('LoadingState', () => {
  it('is a status region that says what is loading', () => {
    render(<LoadingState label="Loading projects…" />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading projects…');
  });
});
