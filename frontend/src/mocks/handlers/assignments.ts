/**
 * Mock of the Milestone 2 assignment endpoints (docs/SPEC.md sections 3.4, 3.5.1 and 3.5.2).
 *
 * These are not in docs/openapi.json yet, so nothing checks the answers below against the real
 * backend; the shapes are the ones marked "pending contract" in src/api/hooks/assignments.ts, and
 * every assumption is listed in docs/frontend.md ("Assumptions about the review API").
 *
 * Time is `Date.now()`, so a test that fakes the clock can let a lease run out, and
 * `setMockLeaseSeconds` (or `?mock_lease_seconds=` in the browser) makes leases short.
 */
import { http, HttpResponse } from 'msw';

import type { ReviewSummary } from '../../api/hooks/assignments';
import type { ApiErrorDetail, Assignment, DraftScore } from '../../api/types';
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
  malformed,
  notFound,
  paginate,
  projectAccess,
  readObject,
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

/** What `userId` could claim, best first: open, a slot free, not reviewed by them already. */
export function claimableItems(projectId: number, userId: number): MockItem[] {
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
    .sort((a, b) => b.priority - a.priority || a.id - b.id);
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
  return assignment ? ({ user, assignment } satisfies Owned) : notFound();
}

/** As `ownAssignment`, for calls that need the lease: 409 once it has passed or the review is over. */
function openAssignment(request: Request, aid: string | readonly string[] | undefined) {
  const owned = ownAssignment(request, aid);
  if (owned instanceof Response) return owned;
  const { assignment } = owned;
  if (
    assignment.status === 'expired' ||
    (assignment.status === 'claimed' && leasePassed(assignment))
  ) {
    return apiError(409, 'lease_expired', 'Your lease on this item has expired.');
  }
  if (assignment.status !== 'claimed') {
    return apiError(409, 'assignment_closed', 'This review is already closed.');
  }
  return owned;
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
  details: ApiErrorDetail[];
}

/**
 * Read `{scores, comment}`. With `complete` (submit) every criterion needs a value on its scale
 * and a rationale where one is required; without it (draft) any subset may be sent and a value
 * may be `null`. Problems are reported as `scores.<criterion id>.<field>` and `comment`.
 */
function parseScores(
  body: Record<string, unknown>,
  criteria: MockCriterion[],
  complete: boolean,
): Parsed {
  const details = unknownFields(body, ['scores', 'comment']);
  const scores: Record<string, DraftScore> = {};
  const sent = isRecord(body.scores) ? body.scores : {};
  if (!isRecord(body.scores)) details.push({ field: 'scores', issue: 'Must be an object.' });

  for (const key of Object.keys(sent)) {
    if (!criteria.some((criterion) => String(criterion.id) === key)) {
      details.push({ field: `scores.${key}`, issue: 'No such criterion in this rubric.' });
    }
  }
  for (const criterion of criteria) {
    const at = `scores.${criterion.id}`;
    const entry = sent[String(criterion.id)];
    if (entry === undefined && !complete) continue;
    if (!isRecord(entry)) {
      details.push({ field: `${at}.value`, issue: 'Choose a value.' });
      continue;
    }
    details.push(...unknownFields(entry, ['value', 'rationale'], `${at}.`));
    const { value = null, rationale = '' } = entry;
    if (value === null ? complete : !onScale(value, criterion)) {
      details.push({
        field: `${at}.value`,
        issue:
          value === null
            ? 'Choose a value.'
            : `Must be a whole number from ${criterion.scale_min} to ${criterion.scale_max}.`,
      });
    }
    if (typeof rationale !== 'string' || rationale.length > MAX_RATIONALE) {
      details.push({
        field: `${at}.rationale`,
        issue: `Must be at most ${MAX_RATIONALE} characters.`,
      });
    } else if (complete && criterion.rationale_required && rationale.trim() === '') {
      details.push({ field: `${at}.rationale`, issue: 'A rationale is required.' });
    }
    scores[String(criterion.id)] = {
      value: onScale(value, criterion) ? value : null,
      rationale: typeof rationale === 'string' ? rationale : '',
    };
  }

  const comment = body.comment ?? '';
  if (typeof comment !== 'string' || comment.length > MAX_COMMENT) {
    details.push({ field: 'comment', issue: `Must be at most ${MAX_COMMENT} characters.` });
  }
  return { draft: { scores, comment: typeof comment === 'string' ? comment : '' }, details };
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
    const assignment: MockAssignment = {
      id: nextId(),
      item_id: item.id,
      project_id: project.id,
      reviewer_id: user.id,
      status: 'claimed',
      draft: { scores: {}, comment: '' },
      claimed_at: new Date().toISOString(),
      lease_expires_at: leaseEnd(project),
      submitted_at: null,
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
    const owned = openAssignment(request, params.aid);
    if (owned instanceof Response) return owned;
    const body = await readObject(request);
    if (!body) return malformed();

    const { assignment } = owned;
    const { draft, details } = parseScores(body, criteriaOf(assignment.project_id), false);
    if (details.length > 0) return validationError(details);
    assignment.draft = draft;
    return HttpResponse.json<Assignment>(toAssignment(assignment));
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
    const owned = openAssignment(request, params.aid);
    if (owned instanceof Response) return owned;
    const body = await readObject(request);
    if (!body) return malformed();

    const { assignment } = owned;
    const { draft, details } = parseScores(body, criteriaOf(assignment.project_id), true);
    if (details.length > 0) return validationError(details);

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
