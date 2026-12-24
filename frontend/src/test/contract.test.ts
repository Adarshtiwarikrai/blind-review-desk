/**
 * The guard that keeps the mock API honest (QA defect D5): these tests prove that it can fail,
 * and that the shared handlers and docs/openapi.json describe the same set of endpoints.
 */
import { describe, expect, it } from 'vitest';

import { handlers } from '../mocks/handlers';
import { contractViolation, documentedOperations, templateOf } from './contract';

const project = {
  id: 1,
  name: 'Summaries',
  description: '',
  status: 'draft',
  reviews_per_item: 2,
  lease_minutes: 30,
  adjudication_threshold: 0.25,
  blind_model_labels: true,
  my_role: 'owner',
  item_counts: { open: 0, needs_adjudication: 0, resolved: 0 },
  created_at: '2026-01-05T14:10:00Z',
};

const answer = (method: string, pathname: string, status: number, body?: unknown) =>
  contractViolation({ method, pathname, status, body });

describe('contractViolation', () => {
  it('accepts an answer the backend could have given', () => {
    expect(answer('GET', '/api/v1/projects/1', 200, project)).toBeNull();
    expect(answer('GET', '/api/v1/projects/7/members', 200, { items: [] })).toBeNull();
    expect(answer('POST', '/api/v1/auth/logout', 204)).toBeNull();
  });

  it('rejects a body with a field missing', () => {
    const incomplete = Object.fromEntries(
      Object.entries(project).filter(([field]) => field !== 'item_counts'),
    );
    expect(answer('GET', '/api/v1/projects/1', 200, incomplete)).toMatch(
      /GET \/api\/v1\/projects\/\{pid\} -> 200: .*item_counts/,
    );
  });

  it('rejects a field the backend does not send', () => {
    expect(answer('GET', '/api/v1/projects/1', 200, { ...project, owner_name: 'Olivia' })).toMatch(
      /must NOT have additional properties/,
    );
  });

  it('rejects a value of the wrong type or outside an enumeration', () => {
    expect(answer('GET', '/api/v1/projects/1', 200, { ...project, id: '1' })).toMatch(/id/);
    expect(answer('GET', '/api/v1/projects/1', 200, { ...project, status: 'open' })).toMatch(
      /status/,
    );
  });

  it('rejects a bare array where the contract wraps the list', () => {
    expect(answer('GET', '/api/v1/projects/7/members', 200, [])).toMatch(/must be object/);
  });

  it('rejects a status the backend never gives on that route', () => {
    expect(answer('GET', '/api/v1/projects/1', 418, {})).toMatch(/never answers this status/);
  });

  it('rejects an error that is not the envelope, and a body where there is none', () => {
    expect(answer('GET', '/api/v1/projects/1', 404, { detail: 'Not found' })).toMatch(/error/);
    expect(answer('POST', '/api/v1/auth/logout', 204, { ok: true })).toMatch(/no body/);
  });

  it('leaves 5xx answers and paths outside the API alone', () => {
    expect(answer('GET', '/api/v1/projects', 502, '<html>')).toBeNull();
    expect(answer('GET', '/somewhere/else', 200, { anything: true })).toBeNull();
  });
});

describe('the mock API and docs/openapi.json', () => {
  const mockedHandlers = handlers.flatMap((handler) => {
    if (!('info' in handler) || !('path' in handler.info)) return [];
    const { method, path } = handler.info;
    const route = String(path).replace(/^\*/, '');
    // `/api/v1/projects/:pid` -> `/api/v1/projects/1`, which the document can then place.
    const template = templateOf(route.replace(/:[^/]+/g, '1'));
    return [
      {
        route: `${String(method)} ${route}`,
        operation: `${String(method)} ${template ?? '(not in the document)'}`,
      },
    ];
  });
  const mocked = mockedHandlers.map(({ operation }) => operation);

  it('mocks only endpoints the backend serves, bar those still to be documented', () => {
    // The Milestone 2 review endpoints are in docs/SPEC.md section 3.4, and Track A adds them to
    // the document on its own branch. Until the two branches meet, nothing validates the answers
    // of these handlers. Once the document names one of them this test fails: take it off the
    // list, and from then on the guard checks every mocked answer of that endpoint.
    const notDocumentedYet = [
      'GET /api/v1/projects/:pid/queue/summary',
      'POST /api/v1/projects/:pid/assignments/claim',
      'GET /api/v1/projects/:pid/assignments/mine',
      'GET /api/v1/assignments/:aid',
      'PUT /api/v1/assignments/:aid/draft',
      'POST /api/v1/assignments/:aid/heartbeat',
      'POST /api/v1/assignments/:aid/release',
      'POST /api/v1/assignments/:aid/submit',
    ];
    expect(
      mockedHandlers
        .filter(({ operation }) => !documentedOperations().includes(operation))
        .map(({ route }) => route)
        .sort(),
    ).toEqual(notDocumentedYet.sort());
  });

  it('mocks every endpoint the backend serves, bar the ones no screen uses yet', () => {
    // Each of these has a screen assigned in docs/SPEC.md (Milestone 1, scope decision); the
    // handler is written with it. An endpoint missing from both lists fails here.
    const notMockedYet = [
      'GET /api/v1/users',
      'POST /api/v1/users',
      'PATCH /api/v1/users/{user_id}',
      'PATCH /api/v1/projects/{pid}/criteria/{cid}',
      'GET /api/v1/projects/{pid}/items/{iid}',
    ];
    expect(
      documentedOperations()
        .filter((operation) => !mocked.includes(operation))
        .sort(),
    ).toEqual(notMockedYet.sort());
  });
});
