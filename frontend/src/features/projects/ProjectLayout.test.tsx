import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { signInAs } from '../../mocks/fixtures/db';
import { server } from '../../mocks/server';
import { expectNoAxeViolations, renderApp } from '../../test/utils';

describe('project page', () => {
  it('shows the project with its status, the caller role and the review settings', async () => {
    signInAs('olivia@kappa.test');
    const { container } = renderApp('/projects/2');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Summarisation quality' }),
    ).toBeInTheDocument();
    expect(document.title).toBe('Summarisation quality · kappa-desk');
    expect(screen.getByText('Your role: Owner')).toBeInTheDocument();
    const projectNav = screen.getByRole('navigation', { name: 'Project' });
    expect(within(projectNav).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByText('Hidden from reviewers')).toBeInTheDocument();
    expect(screen.getByText('25% disagreement')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('does not reveal whether a project exists to someone who is not a member', async () => {
    signInAs('ravi@kappa.test');
    const { container } = renderApp('/projects/1');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Project not found' }),
    ).toBeInTheDocument();
    expect(screen.getByText('It does not exist, or you are not a member of it.')).toBeVisible();
    await expectNoAxeViolations(container);
  });

  it('treats a malformed project id as an unknown page', async () => {
    signInAs('olivia@kappa.test');
    renderApp('/projects/abc');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Page not found' }),
    ).toBeInTheDocument();
  });

  it('offers a retry when the project fails to load', async () => {
    signInAs('olivia@kappa.test');
    server.use(http.get('*/api/v1/projects/2', () => HttpResponse.error(), { once: true }));
    const { user } = renderApp('/projects/2');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load the project');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Summarisation quality' }),
    ).toBeInTheDocument();
  });
});
