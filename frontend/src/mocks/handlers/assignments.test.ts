/**
 * The mock of the review endpoints, called directly: it has to behave as docs/SPEC.md sections
 * 3.4, 3.5.1 and 3.5.2 describe, because the workspace's error paths are tested against it.
 * Time is faked, never waited for.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/client';
import { ApiError } from '../../api/errors';
import { claimAssignment, fetchAssignment } from '../../api/hooks/assignments';
import type { QueueSummary } from '../../api/types';
import type { Assignment } from '../../api/types';
import { db, setMockLeaseSeconds, signInAs } from '../fixtures/db';
import { MODEL_LABELS } from '../fixtures/items';
import { ACTIVE_PROJECT_ID, DRAFT_PROJECT_ID } from '../fixtures/projects';

const RITA = 'rita@kappa.test';
const RAVI = 'ravi@kappa.test';

const complete = {
  scores: {
    '1': { value: 4, rationale: '' },
    '2': { value: 3, rationale: '' },
    '3': { value: 5, rationale: '' },
    '4': { value: 1, rationale: 'Two claims are not in the article.' },
  },
  comment: '',
};

async function failure(call: Promise<unknown>): Promise<ApiError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('Expected the call to be refused');
}

async function claim(): Promise<Assignment> {
  const assignment = await claimAssignment(ACTIVE_PROJECT_ID);
  if (!assignment) throw new Error('Expected an item to claim');
  return assignment;
}

const summary = () => api.get<QueueSummary>(`/projects/${ACTIVE_PROJECT_ID}/queue/summary`);

afterEach(() => {
  vi.useRealTimers();
});

describe('claim', () => {
  it('hands out the open item with the highest priority and takes one of its slots', async () => {
    signInAs(RITA);
    const assignment = await claim();

    expect(assignment.status).toBe('claimed');
    expect(assignment.item.external_id).toBe('sum-0007');
    expect(assignment.criteria.map((criterion) => criterion.key)).toEqual([
      'accuracy',
      'coverage',
      'fluency',
      'verdict',
    ]);
    expect(assignment.draft).toEqual({ scores: {}, comment: '' });
    expect(db.items.find((item) => item.id === 7)?.slots_taken).toBe(2);
  });

  it('is idempotent: a second claim returns the same assignment', async () => {
    signInAs(RITA);
    const first = await claim();
    const second = await claim();

    expect(second.id).toBe(first.id);
    expect(db.assignments.filter((assignment) => assignment.status === 'claimed')).toHaveLength(1);
  });

  it('gives two reviewers different items once the first has no slot left', async () => {
    signInAs(RITA);
    const ritas = await claim();
    signInAs(RAVI);
    const ravis = await claim();

    expect(ravis.item.id).not.toBe(ritas.item.id);
  });

  it('answers 204 when nothing is claimable', async () => {
    signInAs(RITA);
    db.items.forEach((item) => (item.status = 'resolved'));

    expect(await claimAssignment(ACTIVE_PROJECT_ID)).toBeNull();
  });

  it('never offers an item the reviewer has already submitted', async () => {
    signInAs(RITA);
    const reviewed = db.items.find((item) => item.id === 3);
    if (!reviewed) throw new Error('Expected seed item 3');
    Object.assign(reviewed, { status: 'open', slots_taken: 1, submitted_count: 1, priority: 99 });

    expect((await claim()).item.id).not.toBe(3);
  });

  it('refuses outside an active project and for members who are not reviewers', async () => {
    signInAs(RITA);
    expect(await failure(claimAssignment(DRAFT_PROJECT_ID))).toMatchObject({
      status: 409,
      code: 'project_not_active',
    });
    signInAs('olivia@kappa.test');
    expect(await failure(claimAssignment(ACTIVE_PROJECT_ID))).toMatchObject({ status: 403 });
  });
});

describe('blind review', () => {
  it('leaves the model label out when the project is blind, and only then', async () => {
    signInAs(RITA);
    const blind = await claim();
    expect(blind.item.model_label).toBeNull();
    expect(JSON.stringify(blind)).not.toMatch(new RegExp(MODEL_LABELS.join('|')));

    const project = db.projects.find((candidate) => candidate.id === ACTIVE_PROJECT_ID);
    if (!project) throw new Error('Expected the active project');
    project.blind_model_labels = false;
    expect((await fetchAssignment(blind.id)).item.model_label).toBe('atlas-1');
  });

  it("answers 404 for another reviewer's assignment", async () => {
    signInAs(RITA);
    const ritas = await claim();
    signInAs(RAVI);

    expect(await failure(fetchAssignment(ritas.id))).toMatchObject({ status: 404 });
    expect(await failure(api.post(`/assignments/${ritas.id}/submit`, complete))).toMatchObject({
      status: 404,
    });
  });
});

describe('draft, heartbeat and release', () => {
  it('stores a partial draft and returns it with the assignment', async () => {
    signInAs(RITA);
    const { id } = await claim();
    const draft = { scores: { '2': { value: null, rationale: 'Half-way through' } }, comment: 'x' };

    await api.put(`/assignments/${id}/draft`, draft);

    expect((await fetchAssignment(id)).draft).toEqual(draft);
  });

  it('refuses a draft value off the scale or for an unknown criterion', async () => {
    signInAs(RITA);
    const { id } = await claim();

    const refused = await failure(
      api.put(`/assignments/${id}/draft`, {
        scores: { '1': { value: 9, rationale: '' }, '77': { value: 1, rationale: '' } },
        comment: '',
      }),
    );

    expect(refused.status).toBe(422);
    expect(refused.details.map((detail) => detail.field)).toEqual(['scores.1.value', 'scores.77']);
  });

  it('extends the lease on a heartbeat', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T10:00:00Z') });
    signInAs(RITA);
    const assignment = await claim();
    expect(assignment.lease_expires_at).toBe('2026-03-01T10:30:00.000Z');

    vi.setSystemTime(new Date('2026-03-01T10:20:00Z'));
    const extended = await api.post<Assignment>(`/assignments/${assignment.id}/heartbeat`);

    expect(extended.lease_expires_at).toBe('2026-03-01T10:50:00.000Z');
  });

  it('gives the item back on release and closes the assignment', async () => {
    signInAs(RITA);
    const { id } = await claim();

    expect(await api.post(`/assignments/${id}/release`)).toBeUndefined();

    expect(db.items.find((item) => item.id === 7)?.slots_taken).toBe(1);
    expect((await summary()).active_assignment_id).toBeNull();
    expect(await failure(api.post(`/assignments/${id}/heartbeat`))).toMatchObject({
      status: 409,
      code: 'assignment_closed',
    });
  });
});

describe('lease expiry', () => {
  it('answers 409 lease_expired once the (short) lease has passed, but still shows the draft', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T10:00:00Z') });
    setMockLeaseSeconds(150);
    signInAs(RITA);
    const { id } = await claim();
    const draft = { scores: { '1': { value: 2, rationale: 'Kept' } }, comment: '' };
    await api.put(`/assignments/${id}/draft`, draft);

    vi.setSystemTime(new Date('2026-03-01T10:02:31Z'));

    for (const call of [
      api.put(`/assignments/${id}/draft`, draft),
      api.post(`/assignments/${id}/heartbeat`),
      api.post(`/assignments/${id}/release`),
      api.post(`/assignments/${id}/submit`, complete),
    ]) {
      expect(await failure(call)).toMatchObject({ status: 409, code: 'lease_expired' });
    }
    expect((await fetchAssignment(id)).draft).toEqual(draft);
  });

  it('returns an abandoned item to the pool, and lets the same reviewer claim it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-01T10:00:00Z') });
    signInAs(RITA);
    const first = await claim();

    vi.setSystemTime(new Date('2026-03-01T10:31:00Z'));
    expect((await summary()).active_assignment_id).toBeNull();
    const second = await claim();

    expect(second.id).not.toBe(first.id);
    expect(second.item.id).toBe(first.item.id);
    expect((await fetchAssignment(first.id)).status).toBe('expired');
  });
});

describe('submit', () => {
  it('stores the scores, counts the review and leaves the queue summary up to date', async () => {
    signInAs(RITA);
    const before = await summary();
    const { id } = await claim();

    await api.post(`/assignments/${id}/submit`, complete);

    const stored = await fetchAssignment(id);
    expect(stored.status).toBe('submitted');
    expect(stored.submitted_at).not.toBeNull();
    expect(stored.draft).toEqual(complete);
    expect(await summary()).toEqual({
      available_to_me: before.available_to_me - 1,
      skipped_by_me: 0,
      submitted_by_me: before.submitted_by_me + 1,
      active_assignment_id: null,
    });
    expect(db.items.find((item) => item.id === 7)).toMatchObject({
      submitted_count: 1,
      status: 'open',
    });
  });

  it('answers 422 with one detail per problem (section 3.5.2)', async () => {
    signInAs(RITA);
    const { id } = await claim();

    // As the backend: what is wrong with the shape of the body is reported first...
    const malformed = await failure(
      api.post(`/assignments/${id}/submit`, {
        scores: { '1': { value: 6, rationale: '' }, '2': { value: null, rationale: '' } },
        comment: 'c'.repeat(4001),
      }),
    );
    expect(malformed).toMatchObject({ status: 422, code: 'validation_failed' });
    expect(malformed.details.map((detail) => detail.field)).toEqual(['scores.2.value', 'comment']);

    // ...and a well-formed review is then held against the rubric, in its order.
    const refused = await failure(
      api.post(`/assignments/${id}/submit`, {
        scores: {
          '1': { value: 6, rationale: '' },
          '4': { value: 2, rationale: '   ' },
          '77': { value: 1, rationale: '' },
        },
        comment: '',
      }),
    );

    expect(refused).toMatchObject({ status: 422, code: 'validation_failed' });
    expect(refused.details.map((detail) => detail.field)).toEqual([
      'scores.1.value',
      'scores.2.value',
      'scores.3.value',
      'scores.4.rationale',
      'scores.77',
    ]);
    expect((await fetchAssignment(id)).status).toBe('claimed');
  });

  it('lists the submitted reviews newest first', async () => {
    signInAs(RITA);
    const { id } = await claim();
    await api.post(`/assignments/${id}/submit`, complete);

    const mine = await api.get<{ items: { id: number }[]; next_cursor: string | null }>(
      `/projects/${ACTIVE_PROJECT_ID}/assignments/mine`,
    );

    expect(mine.items.map((review) => review.id)).toEqual([id, 2, 1]);
    expect(mine.next_cursor).toBeNull();
  });
});
