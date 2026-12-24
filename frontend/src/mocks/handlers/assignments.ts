/**
 * Mock of the Milestone 2 assignment endpoints (docs/SPEC.md sections 3.4.2, 3.5.1 and 3.5.2).
 *
 * Every answer below is validated against docs/openapi.json by the tests (`src/test/contract.ts`),
 * and `src/mocks/reviewParity.test.ts` pins the behaviour the document cannot express.
 *
 * Time is `Date.now()`, so a test that fakes the clock can let a lease run out, and
 * `setMockLeaseSeconds` (or `?mock_lease_seconds=` in the browser) makes leases short.
 */
import { http, HttpResponse } from 'msw';

import type { ApiErrorDetail, Assignment, DraftScore, ReviewSummary } from '../../api/types';
import type { MockAssignment } from '../fixtures/assignments';
import type { MockCriterion } from '../fixtures/criteria';
import { db, nextId } from '../fixtures/db';
import type { MockItem } from '../fixtures/items';
import type { MockProject } from '../fixtures/projects';
import type { MockUser } from '../fixtures/users';
import { criteriaOf, toCriterion } from './criteria';
import {
  apiError,
  authenticate,
  forbidden,
  malformed,
  notFound,
  paginate,
  projectAccess,
  readObject,
  roleIn,
  validationError,
} from './support';

const MAX_RATIONALE = 2000;
const MAX_COMMENT = 4000;

function itemOf(assignment: MockAssignment): MockItem {
  const item = db.items.find((candidate) => candidate.id === assignment.item_id);
  if (!item) throw new Error(`Assignment ${assignment.id} points at an unknown item`);
  return item;
}

function projectOf(assignment: MockAssignment): MockProject {
  const project = db.projects.find((candidate) => candidate.id === assignment.project_id);
  if (!project) throw new Error(`Assignment ${assignment.id} points at an unknown project`);
  return project;
}

function leasePassed(assignment: MockAssignment): boolean {
  return Date.parse(assignment.lease_expires_at) < Date.now();
}

/** Step 1 of the claim algorithm: abandoned items go back to the pool. */
export function reclaimExpiredLeases(projectId: number): void {
  for (const assignment of db.assignments) {
    if (
      assignment.project_id !== projectId ||
      assignment.status !== 'claimed' ||
      !leasePassed(assignment)
    ) {
      continue;
    }
    assignment.status = 'expired';
    const item = itemOf(assignment);
    item.slots_taken = Math.max(item.submitted_count, item.slots_taken - 1);
  }
}

/** Whether `userId` released ("skipped") the item at some point. */
export function skippedBy(itemId: number, userId: number): boolean {
  return db.assignments.some(
    (assignment) =>
      assignment.item_id === itemId &&
      assignment.reviewer_id === userId &&
      assignment.status === 'released',
  );
}

/**
 * What `userId` could claim, in the order a claim hands it out: open, a slot free, not reviewed
 * by them already; best first, but everything they skipped before comes after everything else
 * (SPEC 3.5.1).
 */
export function claimableItems(projectId: number, userId: number): MockItem[] {
  const skipped = (item: MockItem) => Number(skippedBy(item.id, userId));
  return db.items
    .filter(
      (item) =>
        item.project_id === projectId &&
        item.status === 'open' &&
        item.slots_taken < item.reviews_needed &&
        !db.assignments.some(
          (assignment) =>
            assignment.item_id === item.id &&
            assignment.reviewer_id === userId &&
            (assignment.status === 'claimed' || assignment.status === 'submitted'),
        ),
    )
    .sort((a, b) => skipped(a) - skipped(b) || b.priority - a.priority || a.id - b.id);
}

/**
 * What the reviewer had saved on their latest earlier assignment of the item, when that one
 * ended without their doing (its lease ran out) and holds anything at all. A released item's
 * draft was given up on purpose and stays discarded (SPEC 3.5.1).
 */
function draftLeftBehind(itemId: number, userId: number): Assignment['draft'] | null {
  const previous = db.assignments
    .filter((assignment) => assignment.item_id === itemId && assignment.reviewer_id === userId)
    .sort((a, b) => b.id - a.id)[0];
  if (previous?.status !== 'expired') return null;
  const { scores, comment } = previous.draft;
  const entered =
    comment !== '' ||
    Object.values(scores).some((score) => score.value !== null || score.rationale !== '');
  return entered ? structuredClone(previous.draft) : null;
}

function leaseEnd(project: MockProject): string {
  const seconds = db.leaseSeconds ?? project.lease_minutes * 60;
  return new Date(Date.now() + seconds * 1000).toISOString();
}

/** A stored assignment as the API answers it. Exported for tests that stage their own answers. */
export function toAssignment(assignment: MockAssignment): Assignment {
  const item = itemOf(assignment);
  const project = projectOf(assignment);
  return {
    id: assignment.id,
    project_id: assignment.project_id,
    status: assignment.status,
    lease_expires_at: assignment.lease_expires_at,
    lease_seconds_remaining:
      assignment.status === 'claimed'
        ? Math.max(0, Math.floor((Date.parse(assignment.lease_expires_at) - Date.now()) / 1000))
        : 0,
    claimed_at: assignment.claimed_at,
    submitted_at: assignment.submitted_at,
    item: {
      id: item.id,
      external_id: item.external_id,
      prompt: item.prompt,
      response: item.response,
      // Blind review: the label never leaves the server, so no client bug can show it.
      model_label: project.blind_model_labels ? null : item.model_label,
      metadata: item.metadata,
    },
    criteria: criteriaOf(assignment.project_id).map(toCriterion),
    draft: assignment.draft,
    skipped_before: assignment.skipped_before,
    draft_recovered: assignment.draft_recovered,
  };
}

interface Owned {
  user: MockUser;
  assignment: MockAssignment;
}

/** The caller's own assignment; anyone else's is 404, as if it did not exist. */
function ownAssignment(request: Request, aid: string | readonly string[] | undefined) {
  const user = authenticate(request);
  if (user instanceof Response) return user;
  const id = Number(aid);
  if (!Number.isSafeInteger(id) || id < 1) {
    return validationError([{ field: 'aid', issue: 'Must be a positive whole number.' }]);
  }
  const assignment = db.assignments.find(
    (candidate) => candidate.id === id && candidate.reviewer_id === user.id,
  );
  if (!assignment) return notFound();
  // Their own assignment is gone for someone who left the project; a member who is no longer
  // a reviewer is refused.
  const role = roleIn(assignment.project_id, user.id);
  if (role === null) return notFound();
  if (role !== 'reviewer') return forbidden();
  return { user, assignment } satisfies Owned;
}

/**
 * What stops work on an assignment, in the backend's order: 409 when the project is archived,
 * once the lease has passed, or when the review is over.
 */
function closedAnswer(assignment: MockAssignment): Response | null {
  if (projectOf(assignment).status === 'archived') {
    return apiError(
      409,
      'project_archived',
      'This project is archived. Reviews in it can no longer be changed or submitted.',
    );
  }
  if (
    assignment.status === 'expired' ||
    (assignment.status === 'claimed' && leasePassed(assignment))
  ) {
    return apiError(409, 'lease_expired', 'Your lease on this item has expired.');
  }
  if (assignment.status !== 'claimed') {
    return apiError(409, 'assignment_closed', 'This review is already closed.');
  }
  return null;
}

/** As `ownAssignment`, for calls that need the lease and carry no body. */
function openAssignment(request: Request, aid: string | readonly string[] | undefined) {
  const owned = ownAssignment(request, aid);
  if (owned instanceof Response) return owned;
  return closedAnswer(owned.assignment) ?? owned;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownFields(body: Record<string, unknown>, known: string[], at = ''): ApiErrorDetail[] {
  return Object.keys(body)
    .filter((field) => !known.includes(field))
    .map((field) => ({ field: `${at}${field}`, issue: 'Unknown field.' }));
}

function onScale(value: unknown, criterion: MockCriterion): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= criterion.scale_min &&
    value <= criterion.scale_max
  );
}

interface Parsed {
  draft: Assignment['draft'];
  /** What is wrong with the shape of the body: reported before the state of the assignment. */
  shape: ApiErrorDetail[];
  /** What the rubric refuses: reported only for an assignment that can still be worked on. */
  content: ApiErrorDetail[];
}

/**
 * Read `{scores, comment}` as the backend does (docs/SPEC.md section 3.4.2). A draft may leave
 * anything out, a value may be `null` and text is stored as typed. A submit (`complete`) needs
 * a value on its scale for every criterion and a rationale where one is required; its text is
 * trimmed before it is measured and stored. Problems are reported as
 * `scores.<criterion id>.<field>`, `scores.<key>` and `comment`.
 */
function parseScores(
  body: Record<string, unknown>,
  criteria: MockCriterion[],
  complete: boolean,
): Parsed {
  const shape = unknownFields(body, ['scores', 'comment']);
  const unknown: ApiErrorDetail[] = [];
  const offScale = new Map<string, ApiErrorDetail>();
  const scores: Record<string, DraftScore> = {};
  const text = (value: string) => (complete ? value.trim() : value);

  const sent = isRecord(body.scores) ? body.scores : {};
  if (body.scores === undefined ? complete : !isRecord(body.scores)) {
    shape.push({ field: 'scores', issue: 'Must be an object.' });
  }

  for (const [key, entry] of Object.entries(sent)) {
    const at = `scores.${key}`;
    if (!isRecord(entry)) {
      shape.push({ field: at, issue: 'Must be an object.' });
      continue;
    }
    shape.push(...unknownFields(entry, ['value', 'rationale'], `${at}.`));
    const { value = null, rationale = '' } = entry;
    if (value === null ? complete : typeof value !== 'number' || !Number.isInteger(value)) {
      shape.push({ field: `${at}.value`, issue: 'Must be a whole number.' });
    }
    if (typeof rationale !== 'string' || text(rationale).length > MAX_RATIONALE) {
      shape.push({
        field: `${at}.rationale`,
        issue: `Must be at most ${MAX_RATIONALE} characters.`,
      });
    }
    const criterion = criteria.find((candidate) => String(candidate.id) === key);
    if (!criterion) {
      unknown.push({ field: at, issue: 'No such criterion in this rubric.' });
      continue;
    }
    scores[key] = {
      value: onScale(value, criterion) ? value : null,
      rationale: typeof rationale === 'string' ? text(rationale) : '',
    };
    if (typeof value === 'number' && Number.isInteger(value) && !onScale(value, criterion)) {
      offScale.set(key, {
        field: `${at}.value`,
        issue: `Must be a whole number from ${criterion.scale_min} to ${criterion.scale_max}.`,
      });
    }
  }
  // A submit is held against the rubric in its order, then the keys that name no criterion;
  // a draft reports its entries in the order they were sent.
  const content: ApiErrorDetail[] = [];
  if (complete) {
    for (const criterion of criteria) {
      const key = String(criterion.id);
      const at = `scores.${key}`;
      const score = scores[key];
      if (!score) {
        content.push({ field: `${at}.value`, issue: 'Choose a value.' });
        continue;
      }
      const wrongValue = offScale.get(key);
      if (wrongValue) content.push(wrongValue);
      if (criterion.rationale_required && score.rationale === '') {
        content.push({ field: `${at}.rationale`, issue: 'A rationale is required.' });
      }
    }
    content.push(...unknown);
  } else {
    for (const key of Object.keys(sent)) {
      const problem = offScale.get(key) ?? unknown.find(({ field }) => field === `scores.${key}`);
      if (problem) content.push(problem);
    }
  }

  const comment = body.comment ?? '';
  if (typeof comment !== 'string' || text(comment).length > MAX_COMMENT) {
    shape.push({ field: 'comment', issue: `Must be at most ${MAX_COMMENT} characters.` });
  }
  return {
    draft: { scores, comment: typeof comment === 'string' ? text(comment) : '' },
    shape,
    content,
  };
}

/**
 * A call that carries a review (draft or submit), checked in the backend's order: the shape of
 * the body, then the assignment and its lease, then the content against the rubric.
 */
async function reviewCall(
  request: Request,
  aid: string | readonly string[] | undefined,
  complete: boolean,
): Promise<Response | { assignment: MockAssignment; draft: Assignment['draft'] }> {
  const signedIn = authenticate(request);
  if (signedIn instanceof Response) return signedIn;
  const body = await readObject(request);
  if (!body) return malformed();
  // The rubric is not known before the assignment is; shape problems do not depend on it.
  const shapeOnly = parseScores(body, [], complete).shape;
  if (shapeOnly.length > 0) return validationError(shapeOnly);

  const owned = ownAssignment(request, aid);
  if (owned instanceof Response) return owned;
  const { assignment } = owned;
  const closed = closedAnswer(assignment);
  if (closed) return closed;
  const { draft, content } = parseScores(body, criteriaOf(assignment.project_id), complete);
  if (content.length > 0) return validationError(content);
  return { assignment, draft };
}

export const assignmentHandlers = [
  http.post('*/api/v1/projects/:pid/assignments/claim', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['reviewer']);
    if (access instanceof Response) return access;
    const { project, user } = access;
    if (project.status !== 'active') {
      return apiError(409, 'project_not_active', 'Items can only be claimed in an active project.');
    }

    reclaimExpiredLeases(project.id);
    const active = db.assignments.find(
      (assignment) =>
        assignment.project_id === project.id &&
        assignment.reviewer_id === user.id &&
        assignment.status === 'claimed',
    );
    if (active) return HttpResponse.json<Assignment>(toAssignment(active));

    const item = claimableItems(project.id, user.id)[0];
    if (!item) return new HttpResponse(null, { status: 204 });
    item.slots_taken += 1;
    const leftBehind = draftLeftBehind(item.id, user.id);
    const assignment: MockAssignment = {
      id: nextId(),
      item_id: item.id,
      project_id: project.id,
      reviewer_id: user.id,
      status: 'claimed',
      draft: leftBehind ?? { scores: {}, comment: '' },
      claimed_at: new Date().toISOString(),
      lease_expires_at: leaseEnd(project),
      submitted_at: null,
      skipped_before: skippedBy(item.id, user.id),
      draft_recovered: leftBehind !== null,
    };
    db.assignments.push(assignment);
    return HttpResponse.json<Assignment>(toAssignment(assignment));
  }),

  http.get('*/api/v1/projects/:pid/assignments/mine', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['reviewer']);
    if (access instanceof Response) return access;
    const rows = db.assignments
      .filter(
        (assignment) =>
          assignment.project_id === access.project.id &&
          assignment.reviewer_id === access.user.id &&
          assignment.status === 'submitted',
      )
      .sort(
        (a, b) =>
          Date.parse(b.submitted_at ?? '') - Date.parse(a.submitted_at ?? '') || b.id - a.id,
      )
      .map((assignment): ReviewSummary => ({
        id: assignment.id,
        item: { id: assignment.item_id, external_id: itemOf(assignment).external_id },
        submitted_at: assignment.submitted_at ?? assignment.claimed_at,
      }));
    return paginate(rows, request);
  }),

  // The one call that still answers after the lease has passed, so the client can show the draft.
  http.get('*/api/v1/assignments/:aid', ({ request, params }) => {
    const owned = ownAssignment(request, params.aid);
    if (owned instanceof Response) return owned;
    return HttpResponse.json<Assignment>(toAssignment(owned.assignment));
  }),

  http.put('*/api/v1/assignments/:aid/draft', async ({ request, params }) => {
    const call = await reviewCall(request, params.aid, false);
    if (call instanceof Response) return call;
    call.assignment.draft = call.draft;
    return HttpResponse.json<Assignment>(toAssignment(call.assignment));
  }),

  http.post('*/api/v1/assignments/:aid/heartbeat', ({ request, params }) => {
    const owned = openAssignment(request, params.aid);
    if (owned instanceof Response) return owned;
    const { assignment } = owned;
    assignment.lease_expires_at = leaseEnd(projectOf(assignment));
    return HttpResponse.json<Assignment>(toAssignment(assignment));
  }),

  http.post('*/api/v1/assignments/:aid/release', ({ request, params }) => {
    const owned = openAssignment(request, params.aid);
    if (owned instanceof Response) return owned;
    const { assignment } = owned;
    assignment.status = 'released';
    const item = itemOf(assignment);
    item.slots_taken = Math.max(item.submitted_count, item.slots_taken - 1);
    return new HttpResponse(null, { status: 204 });
  }),

  http.post('*/api/v1/assignments/:aid/submit', async ({ request, params }) => {
    const call = await reviewCall(request, params.aid, true);
    if (call instanceof Response) return call;
    const { assignment, draft } = call;

    assignment.draft = draft;
    assignment.status = 'submitted';
    assignment.submitted_at = new Date().toISOString();
    const item = itemOf(assignment);
    item.submitted_count += 1;
    // The mock does not compute disagreement (section 3.5.2): a fully reviewed item is resolved.
    if (item.submitted_count >= item.reviews_needed) {
      item.status = 'resolved';
      item.disagreement = 0;
    }
    return HttpResponse.json<Assignment>(toAssignment(assignment));
  }),
];
