import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../mocks/server';
import { expectNoAxeViolations, renderWithProviders } from '../test/utils';
import { ScaffoldHome } from './ScaffoldHome';

describe('ScaffoldHome', () => {
  it('shows the API as ok when the health check succeeds', async () => {
    const { container } = renderWithProviders(<ScaffoldHome />);

    expect(screen.getByRole('heading', { level: 1, name: 'kappa-desk' })).toBeInTheDocument();
    expect(await screen.findByText('ok')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('shows the API as unreachable when the health check fails', async () => {
    server.use(
      http.get('*/api/v1/healthz', () =>
        HttpResponse.json(
          {
            error: { code: 'db_unavailable', message: 'The database is unreachable.', details: [] },
          },
          { status: 503 },
        ),
      ),
    );

    renderWithProviders(<ScaffoldHome />);

    expect(await screen.findByText('unreachable')).toBeInTheDocument();
  });
});
