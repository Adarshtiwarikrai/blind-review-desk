import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';

import { server } from '../mocks/server';
import { allowOffContractAnswers } from '../test/contract';
import { api } from './client';
import { ApiError } from './errors';
import type { Health } from './types';

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw new Error('Expected the request to fail with ApiError');
  return error;
}

describe('api client', () => {
  // The client must cope with any answer at all; these tests feed it ones no backend gives.
  beforeEach(allowOffContractAnswers);

  it('returns the parsed JSON body', async () => {
    await expect(api.get<Health>('/healthz')).resolves.toEqual({ status: 'ok' });
  });

  it('sends credentials, the CSRF header and a JSON body', async () => {
    let seen: Request | undefined;
    server.use(
      http.post('*/api/v1/projects', ({ request }) => {
        seen = request.clone();
        return HttpResponse.json({ id: 1 }, { status: 201 });
      }),
    );

    await api.post('/projects', { name: 'Summaries' }, { query: { dry_run: true, skip: null } });

    expect(seen?.headers.get('X-Requested-With')).toBe('kappa-desk');
    expect(seen?.headers.get('Content-Type')).toBe('application/json');
    expect(seen?.credentials).toBe('include');
    expect(new URL(seen?.url ?? '').search).toBe('?dry_run=true');
    await expect(seen?.json()).resolves.toEqual({ name: 'Summaries' });
  });

  it('resolves with undefined for 204', async () => {
    server.use(http.post('*/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })));

    await expect(api.post('/auth/logout')).resolves.toBeUndefined();
  });

  it('turns the error envelope into a typed ApiError', async () => {
    server.use(
      http.put('*/api/v1/projects/1/criteria', () =>
        HttpResponse.json(
          {
            error: {
              code: 'validation_failed',
              message: 'Some fields are invalid.',
              details: [{ field: 'criteria.1.key', issue: 'duplicate key' }, { bogus: true }],
            },
          },
          { status: 422 },
        ),
      ),
    );

    const error = await failure(api.put('/projects/1/criteria', []));

    expect(error).toMatchObject({
      status: 422,
      code: 'validation_failed',
      message: 'Some fields are invalid.',
      details: [{ field: 'criteria.1.key', issue: 'duplicate key' }],
    });
  });

  it('keeps the request id of an internal error', async () => {
    server.use(
      http.get('*/api/v1/projects', () =>
        HttpResponse.json(
          {
            error: { code: 'internal_error', message: 'Internal server error.', request_id: 'r1' },
          },
          { status: 500 },
        ),
      ),
    );

    const error = await failure(api.get('/projects'));

    expect(error.requestId).toBe('r1');
    expect(error.details).toEqual([]);
  });

  it('reports a non-envelope failure as unexpected_response', async () => {
    server.use(http.get('*/api/v1/projects', () => new HttpResponse('<html>', { status: 502 })));

    const error = await failure(api.get('/projects'));

    expect(error).toMatchObject({ status: 502, code: 'unexpected_response' });
  });

  it('keeps the body of an error answer that is not the envelope', async () => {
    const report = { batch_id: null, total_lines: 2, accepted: 0, rejected: 1, errors: [] };
    server.use(
      http.post('*/api/v1/projects/1/imports', () => HttpResponse.json(report, { status: 422 })),
    );

    const error = await failure(api.post('/projects/1/imports', new FormData()));

    expect(error).toMatchObject({ status: 422, code: 'unexpected_response', body: report });
  });

  it('reports a network failure as network_error with status 0', async () => {
    server.use(http.get('*/api/v1/projects', () => HttpResponse.error()));

    const error = await failure(api.get('/projects'));

    expect(error).toMatchObject({ status: 0, code: 'network_error' });
  });
});
