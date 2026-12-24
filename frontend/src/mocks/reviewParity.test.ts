/**
 * Parity of the MSW mock of the review API with the real backend (docs/SPEC.md section 6: "Mock
 * handlers must enforce the same validation rules and error codes as the contract").
 *
 * Each case calls the mock directly and asserts what the FastAPI service answered for the same
 * request in the Milestone 2 integration pass. The shape of every mock answer is checked
 * separately against docs/openapi.json (`src/test/contract.ts`); these cases cover behaviour
 * the document cannot express (defect M2-D8 of the M2 integration report was that the mock
 * differed in the last four).
 */
import { describe, expect, it } from 'vitest';

import { db, signInAs } from './fixtures/db';
import { ACTIVE_PROJECT_ID } from './fixtures/projects';

const BASE = 'http://localhost/api/v1';
const CSRF = { 'X-Requested-With': 'kappa-desk', 'Content-Type': 'application/json' };

describe('M2-D8: parity of the review mock with the backend', () => {
  async function call(method: string, path: string, body?: unknown) {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: CSRF,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  }

  async function claimAsRita() {
    signInAs('rita@kappa.test');
    const claimed = await call('POST', `/projects/${ACTIVE_PROJECT_ID}/assignments/claim`);
    return claimed.body as { id: number };
  }

  it('answers the same statuses as the backend along a claim, draft, submit and second submit', async () => {
    const { id } = await claimAsRita();
    const scores = {
      '1': { value: 4, rationale: '' },
      '2': { value: 3, rationale: '' },
      '3': { value: 5, rationale: '' },
      '4': { value: 1, rationale: 'Because.' },
    };

    expect((await call('PUT', `/assignments/${id}/draft`, { scores: {} })).status).toBe(200);
    expect((await call('POST', `/assignments/${id}/heartbeat`)).status).toBe(200);
    expect((await call('POST', `/assignments/${id}/submit`, { scores: {} })).status).toBe(422);
    expect((await call('POST', `/assignments/${id}/submit`, { scores })).status).toBe(200);
    const again = await call('POST', `/assignments/${id}/submit`, { scores });
    expect(again).toMatchObject({ status: 409, body: { error: { code: 'assignment_closed' } } });
    expect((await call('GET', `/assignments/${id}`)).body).toMatchObject({
      status: 'submitted',
      draft: { scores },
    });
  });

  it('stores a partial draft as sent, without inventing the criteria left out', async () => {
    const { id } = await claimAsRita();

    const saved = await call('PUT', `/assignments/${id}/draft`, {
      scores: { '1': { value: 4, rationale: '' } },
    });

    // Backend: {"scores": {"1": {"value": 4, "rationale": ""}}, "comment": ""}
    expect((saved.body as { draft: unknown }).draft).toEqual({
      scores: { '1': { value: 4, rationale: '' } },
      comment: '',
    });
  });

  it('accepts an empty draft body: every part of a draft is optional', async () => {
    const { id } = await claimAsRita();

    // Backend: `{}` clears the draft and answers 200 (docs/backend.md, "Draft body").
    expect((await call('PUT', `/assignments/${id}/draft`, {})).status).toBe(200);
  });

  it('trims the rationales of a submitted review, as the backend does', async () => {
    const { id } = await claimAsRita();

    const submitted = await call('POST', `/assignments/${id}/submit`, {
      scores: {
        '1': { value: 4, rationale: '' },
        '2': { value: 3, rationale: '' },
        '3': { value: 5, rationale: '' },
        '4': { value: 1, rationale: '  Because.\n' },
      },
    });

    expect(submitted.status).toBe(200);
    expect(db.assignments.find((assignment) => assignment.id === id)?.draft.scores['4']).toEqual({
      value: 1,
      rationale: 'Because.',
    });
  });

  it('checks the shape of a body before the state of the assignment (422 before 409)', async () => {
    const { id } = await claimAsRita();
    await call('POST', `/assignments/${id}/release`);

    // Backend: a body whose shape is wrong is 422 even on a closed assignment.
    const refused = await call('PUT', `/assignments/${id}/draft`, { scores: [] });

    expect(refused.status).toBe(422);
    // ...and a well-formed one is told about the assignment, not about the rubric.
    const closed = await call('POST', `/assignments/${id}/submit`, { scores: {} });
    expect(closed).toMatchObject({ status: 409, body: { error: { code: 'assignment_closed' } } });
  });

  it('answers 404 to a reviewer who left the project and 403 to one whose role changed', async () => {
    const { id } = await claimAsRita();
    const membership = db.members.find(
      (member) => member.project_id === ACTIVE_PROJECT_ID && member.user_id === db.sessionUserId,
    );
    if (!membership) throw new Error('Expected rita to be a member');

    membership.role = 'adjudicator';
    expect((await call('GET', `/assignments/${id}`)).status).toBe(403);
    expect((await call('POST', `/assignments/${id}/heartbeat`)).status).toBe(403);

    db.members.splice(db.members.indexOf(membership), 1);
    expect((await call('GET', `/assignments/${id}`)).status).toBe(404);
    expect((await call('PUT', `/assignments/${id}/draft`, {})).status).toBe(404);
  });
});
