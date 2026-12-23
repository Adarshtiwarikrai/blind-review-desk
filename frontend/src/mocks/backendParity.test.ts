/**
 * Parity of the MSW mock with the real backend (docs/SPEC.md section 6: "Mock handlers must
 * enforce the same validation rules and error codes as the contract").
 *
 * Each case calls the mock API directly and asserts what the FastAPI service answers for the
 * same request, as observed in the Milestone 1 integration pass. They are all part of defect D5
 * in `_specs/kappa-desk-M1-test-report.md` and marked `it.fails`: the app works against both
 * (see `src/test/realBackendContract.test.tsx`), but `make fe-mock` and every page test exercise
 * answers the backend never gives. Remove a marker when its handler is aligned.
 */
import { describe, expect, it } from 'vitest';

import { signInAs } from './fixtures/db';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from './fixtures/projects';

const BASE = 'http://localhost/api/v1';
const CSRF = { 'X-Requested-With': 'kappa-desk' };

interface Answer {
  status: number;
  body: unknown;
}

async function call(method: string, path: string, init: RequestInit = {}): Promise<Answer> {
  const response = await fetch(`${BASE}${path}`, {
    ...init,
    method,
    headers: { ...CSRF, ...init.headers },
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

function upload(lines: string[], mode: 'strict' | 'skip_invalid' = 'strict'): Promise<Answer> {
  const body = new FormData();
  body.append('file', new File([lines.join('\n')], 'items.jsonl'));
  return call('POST', `/projects/${DRAFT_PROJECT_ID}/imports?mode=${mode}`, { body });
}

const line = (id: string) =>
  JSON.stringify({ external_id: id, prompt: 'p', response: 'r', model_label: 'm' });

const errorCode = (answer: Answer) =>
  (answer.body as { error?: { code?: string } }).error?.code ?? null;

describe('mock API parity with the backend (D5)', () => {
  it.fails('wraps the members list in `{items}`', async () => {
    signInAs('olivia@kappa.test');
    const answer = await call('GET', `/projects/${ACTIVE_PROJECT_ID}/members`);
    expect(Object.keys(answer.body as object)).toEqual(['items']);
  });

  it.fails('wraps the criteria list in `{items}`', async () => {
    signInAs('olivia@kappa.test');
    const answer = await call('GET', `/projects/${ACTIVE_PROJECT_ID}/criteria`);
    expect(Object.keys(answer.body as object)).toEqual(['items']);
  });

  it.fails('answers malformed JSON with 400 `malformed_request`', async () => {
    signInAs('olivia@kappa.test');
    const answer = await call('POST', '/projects', {
      body: '{nope',
      headers: { 'Content-Type': 'application/json' },
    });
    expect([answer.status, errorCode(answer)]).toEqual([400, 'malformed_request']);
  });

  it.fails('adds the error envelope to the report of a strict 422', async () => {
    signInAs('olivia@kappa.test');
    const answer = await upload([line('a-1'), '{not json']);
    expect(answer.status).toBe(422);
    expect(errorCode(answer)).toBe('validation_failed');
  });

  it('reports an unparseable line with `field: ""`, the whole line', async () => {
    signInAs('olivia@kappa.test');
    const answer = await upload([line('a-1'), '{not json']);
    const { errors } = answer.body as { errors: { line: number; field: string }[] };
    expect(errors.map((error) => [error.line, error.field])).toEqual([[2, '']]);
  });

  it.fails('skips blank lines instead of rejecting them, keeping physical numbers', async () => {
    signInAs('olivia@kappa.test');
    const answer = await upload([line('a-1'), '', '{not json'], 'skip_invalid');
    const report = answer.body as { total_lines: number; rejected: number };
    expect([report.total_lines, report.rejected]).toEqual([2, 1]);
  });

  it.fails('answers more than 5000 lines with 413 `payload_too_large`', async () => {
    signInAs('olivia@kappa.test');
    const answer = await upload(Array.from({ length: 5001 }, (_, n) => line(`a-${n}`)));
    expect([answer.status, errorCode(answer)]).toEqual([413, 'payload_too_large']);
  });
});
