import { http, HttpResponse } from 'msw';

import type { ApiErrorDetail, Criterion, CriterionInput, ItemList } from '../../api/types';
import type { MockCriterion } from '../fixtures/criteria';
import { db, nextId } from '../fixtures/db';
import {
  apiError,
  malformed,
  notFound,
  projectAccess,
  projectArchived,
  readObject,
  validationError,
} from './support';

const KEY_PATTERN = /^[a-z][a-z0-9_]{1,30}$/;

export function toCriterion(stored: MockCriterion): Criterion {
  const criterion: Partial<MockCriterion> = { ...stored };
  delete criterion.project_id;
  return criterion as Criterion;
}

export function criteriaOf(projectId: number): MockCriterion[] {
  return db.criteria
    .filter((criterion) => criterion.project_id === projectId)
    .sort((a, b) => a.position - b.position);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value);

/** Validate one criterion against docs/SPEC.md section 3.3; `at` is its path in the body. */
function criterionErrors(entry: Record<string, unknown>, at: string): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];
  const add = (field: string, issue: string) => details.push({ field: `${at}.${field}`, issue });
  const { key, title, description, kind, scale_min, scale_max, labels, weight } = entry;

  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    add(
      'key',
      'Must start with a lowercase letter and use only a-z, 0-9 and _ (2 to 31 characters).',
    );
  }
  if (typeof title !== 'string' || title.trim() === '' || title.length > 200) {
    add('title', 'Must be between 1 and 200 characters.');
  }
  if (typeof description !== 'string' || description.length > 2000) {
    add('description', 'Must be at most 2000 characters.');
  }
  if (kind !== 'ordinal' && kind !== 'nominal') add('kind', 'Must be ordinal or nominal.');
  if (!(typeof weight === 'number' && weight > 0 && weight <= 999.99)) {
    add('weight', 'Must be greater than 0 and at most 999.99.');
  }
  if (typeof entry.rationale_required !== 'boolean') {
    add('rationale_required', 'Must be true or false.');
  }

  if (!isInteger(scale_min)) add('scale_min', 'Must be a whole number.');
  if (!isInteger(scale_max)) add('scale_max', 'Must be a whole number.');
  if (!isInteger(scale_min) || !isInteger(scale_max)) return details;
  if (scale_max <= scale_min) add('scale_max', 'Must be greater than scale_min.');
  else if (scale_max - scale_min > 9) add('scale_max', 'A scale has at most 10 points.');
  if (kind === 'nominal' && scale_min !== 0) add('scale_min', 'Must be 0 for a nominal criterion.');

  if (!Array.isArray(labels)) {
    add('labels', 'Must be a list.');
    return details;
  }
  const seen = new Set<number>();
  labels.forEach((label: unknown, index) => {
    if (!isRecord(label) || !isInteger(label.value) || typeof label.label !== 'string') {
      add(`labels.${index}`, 'Must have a whole-number value and a label.');
      return;
    }
    if (label.value < scale_min || label.value > scale_max || seen.has(label.value)) {
      add(`labels.${index}.value`, 'Must be a distinct value on the scale.');
    }
    if (label.label.trim() === '') add(`labels.${index}.label`, 'Must not be empty.');
    seen.add(label.value);
  });
  if (kind === 'nominal' && seen.size !== scale_max - scale_min + 1) {
    add('labels', 'A nominal criterion needs one label per value.');
  }
  return details;
}

export const criteriaHandlers = [
  http.get('*/api/v1/projects/:pid/criteria', ({ request, params }) => {
    const access = projectAccess(request, params.pid, 'member');
    if (access instanceof Response) return access;
    return HttpResponse.json<ItemList<Criterion>>({
      items: criteriaOf(access.project.id).map(toCriterion),
    });
  }),

  http.put('*/api/v1/projects/:pid/criteria', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const body = await readObject(request);
    if (!body) return malformed();
    const { project } = access;

    if (project.status !== 'draft') {
      return apiError(
        409,
        'rubric_frozen',
        'The rubric was frozen when the project was published.',
      );
    }
    const entries = body.criteria;
    if (!Array.isArray(entries) || !entries.every(isRecord)) {
      return validationError([{ field: 'criteria', issue: 'Must be a list of criteria.' }]);
    }

    const details = entries.flatMap((entry, index) => criterionErrors(entry, `criteria.${index}`));
    entries.forEach((entry, index) => {
      if (entries.findIndex((other) => other.key === entry.key) !== index) {
        details.push({ field: `criteria.${index}.key`, issue: 'Keys must be unique.' });
      }
    });
    if (details.length > 0) return validationError(details);

    const replacement = (entries as unknown as CriterionInput[]).map(
      (entry, index): MockCriterion => ({
        id: nextId(),
        project_id: project.id,
        position: index + 1,
        key: entry.key,
        title: entry.title,
        description: entry.description,
        kind: entry.kind,
        scale_min: entry.scale_min,
        scale_max: entry.scale_max,
        labels: entry.labels.map(({ value, label }) => ({ value, label })),
        weight: entry.weight,
        rationale_required: entry.rationale_required,
      }),
    );
    db.criteria = [
      ...db.criteria.filter((criterion) => criterion.project_id !== project.id),
      ...replacement,
    ];
    return HttpResponse.json<ItemList<Criterion>>({ items: replacement.map(toCriterion) });
  }),

  // Wording only, and the one change to a rubric that is still possible after publishing.
  http.patch('*/api/v1/projects/:pid/criteria/:cid', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const body = await readObject(request);
    if (!body) return malformed();
    const criterion = db.criteria.find(
      (candidate) =>
        candidate.id === Number(params.cid) && candidate.project_id === access.project.id,
    );
    if (!criterion) return notFound();

    const { title, description } = body;
    const details: ApiErrorDetail[] = Object.keys(body)
      .filter((field) => field !== 'title' && field !== 'description')
      .map((field) => ({ field, issue: 'Unknown field.' }));
    // `null` means "leave as it is", as in `CriterionUpdate`.
    if (
      title !== undefined &&
      title !== null &&
      (typeof title !== 'string' || title.length < 1 || title.length > 200)
    ) {
      details.push({ field: 'title', issue: 'Must be between 1 and 200 characters.' });
    }
    if (
      description !== undefined &&
      description !== null &&
      (typeof description !== 'string' || description.length > 2000)
    ) {
      details.push({ field: 'description', issue: 'Must be at most 2000 characters.' });
    }
    if (details.length > 0) return validationError(details);
    if (access.project.status === 'archived') return projectArchived();

    if (typeof title === 'string') criterion.title = title;
    if (typeof description === 'string') criterion.description = description;
    return HttpResponse.json<Criterion>(toCriterion(criterion));
  }),
];
