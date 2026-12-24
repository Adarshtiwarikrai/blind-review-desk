import { http, HttpResponse } from 'msw';

import type { ApiErrorDetail, Project } from '../../api/types';
import { db, nextId } from '../fixtures/db';
import type { MockItem } from '../fixtures/items';
import type { MockProject } from '../fixtures/projects';
import type { MockUser } from '../fixtures/users';
import {
  apiError,
  authenticate,
  endClaims,
  malformed,
  paginate,
  projectAccess,
  projectArchived,
  readObject,
  roleIn,
  validationError,
} from './support';

const STATUSES: readonly string[] = ['draft', 'active', 'archived'];

function countItems(projectId: number, status: MockItem['status']): number {
  return db.items.filter((item) => item.project_id === projectId && item.status === status).length;
}

export function toProject(project: MockProject, user: MockUser): Project {
  return {
    ...project,
    my_role: roleIn(project.id, user.id),
    item_counts: {
      open: countItems(project.id, 'open'),
      needs_adjudication: countItems(project.id, 'needs_adjudication'),
      resolved: countItems(project.id, 'resolved'),
    },
  };
}

/** Validate the editable project fields that are present in `body` (section 3.3 limits). */
export function projectFieldErrors(body: Record<string, unknown>): ApiErrorDetail[] {
  const details: ApiErrorDetail[] = [];
  const { name, description, reviews_per_item, lease_minutes, adjudication_threshold } = body;

  if ('name' in body) {
    const length = typeof name === 'string' ? name.trim().length : 0;
    if (length < 3 || length > 80) {
      details.push({ field: 'name', issue: 'Must be between 3 and 80 characters.' });
    }
  }
  if ('description' in body && (typeof description !== 'string' || description.length > 2000)) {
    details.push({ field: 'description', issue: 'Must be at most 2000 characters.' });
  }
  const integerBetween = (value: unknown, min: number, max: number) =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
  if ('reviews_per_item' in body && !integerBetween(reviews_per_item, 1, 5)) {
    details.push({ field: 'reviews_per_item', issue: 'Must be a whole number from 1 to 5.' });
  }
  if ('lease_minutes' in body && !integerBetween(lease_minutes, 5, 240)) {
    details.push({ field: 'lease_minutes', issue: 'Must be a whole number from 5 to 240.' });
  }
  if (
    'adjudication_threshold' in body &&
    !(
      typeof adjudication_threshold === 'number' &&
      adjudication_threshold >= 0 &&
      adjudication_threshold <= 1
    )
  ) {
    details.push({ field: 'adjudication_threshold', issue: 'Must be between 0 and 1.' });
  }
  if ('blind_model_labels' in body && typeof body.blind_model_labels !== 'boolean') {
    details.push({ field: 'blind_model_labels', issue: 'Must be true or false.' });
  }
  return details;
}

export function nameTaken(name: string, exceptId?: number): boolean {
  return db.projects.some(
    (project) =>
      project.id !== exceptId && project.name.toLowerCase() === name.trim().toLowerCase(),
  );
}

export const nameConflict = () =>
  apiError(409, 'project_name_taken', 'A project with this name already exists.');

export const projectHandlers = [
  http.get('*/api/v1/projects', ({ request }) => {
    const user = authenticate(request);
    if (user instanceof Response) return user;

    const status = new URL(request.url).searchParams.get('status');
    if (status !== null && !STATUSES.includes(status)) {
      return validationError([{ field: 'status', issue: 'Unknown status.' }]);
    }
    const visible = db.projects
      .filter((project) => user.is_admin || roleIn(project.id, user.id) !== null)
      .filter((project) => status === null || project.status === status)
      .sort((a, b) => b.id - a.id)
      .map((project) => toProject(project, user));
    return paginate(visible, request);
  }),

  http.post('*/api/v1/projects', async ({ request }) => {
    const user = authenticate(request);
    if (user instanceof Response) return user;
    const body = await readObject(request);
    if (!body) return malformed();

    const details = projectFieldErrors({ name: undefined, ...body });
    if (details.length > 0) return validationError(details);
    const name = String(body.name).trim();
    if (nameTaken(name)) return nameConflict();

    const project: MockProject = {
      id: nextId(),
      name,
      description: typeof body.description === 'string' ? body.description : '',
      status: 'draft',
      reviews_per_item: typeof body.reviews_per_item === 'number' ? body.reviews_per_item : 2,
      lease_minutes: typeof body.lease_minutes === 'number' ? body.lease_minutes : 30,
      adjudication_threshold:
        typeof body.adjudication_threshold === 'number' ? body.adjudication_threshold : 0.25,
      blind_model_labels:
        typeof body.blind_model_labels === 'boolean' ? body.blind_model_labels : true,
      created_at: new Date().toISOString(),
    };
    db.projects.push(project);
    db.members.push({
      project_id: project.id,
      user_id: user.id,
      role: 'owner',
      added_at: project.created_at,
    });
    return HttpResponse.json<Project>(toProject(project, user), { status: 201 });
  }),

  http.get('*/api/v1/projects/:pid', ({ request, params }) => {
    const access = projectAccess(request, params.pid, 'member');
    if (access instanceof Response) return access;
    return HttpResponse.json<Project>(toProject(access.project, access.user));
  }),

  http.patch('*/api/v1/projects/:pid', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const body = await readObject(request);
    if (!body) return malformed();
    const { project, user } = access;

    const details = projectFieldErrors(body);
    if (details.length > 0) return validationError(details);
    if (project.status === 'archived') return projectArchived();
    if (typeof body.name === 'string' && nameTaken(body.name, project.id)) return nameConflict();
    if (
      'reviews_per_item' in body &&
      body.reviews_per_item !== project.reviews_per_item &&
      project.status !== 'draft'
    ) {
      return apiError(
        409,
        'project_not_draft',
        'Reviews per item can only be changed while the project is a draft.',
      );
    }

    if (typeof body.name === 'string') project.name = body.name.trim();
    if (typeof body.description === 'string') project.description = body.description;
    if (typeof body.reviews_per_item === 'number') project.reviews_per_item = body.reviews_per_item;
    if (typeof body.lease_minutes === 'number') project.lease_minutes = body.lease_minutes;
    if (typeof body.adjudication_threshold === 'number') {
      project.adjudication_threshold = body.adjudication_threshold;
    }
    if (typeof body.blind_model_labels === 'boolean') {
      project.blind_model_labels = body.blind_model_labels;
    }
    return HttpResponse.json<Project>(toProject(project, user));
  }),

  http.post('*/api/v1/projects/:pid/publish', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const { project, user } = access;
    if (project.status !== 'draft') {
      return apiError(409, 'project_not_draft', 'Only a draft project can be published.');
    }
    if (!db.criteria.some((criterion) => criterion.project_id === project.id)) {
      return apiError(409, 'rubric_empty', 'Add at least one criterion before publishing.');
    }
    project.status = 'active';
    return HttpResponse.json<Project>(toProject(project, user));
  }),

  http.post('*/api/v1/projects/:pid/archive', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const { project, user } = access;
    if (project.status !== 'active') {
      return apiError(409, 'project_not_active', 'Only an active project can be archived.');
    }
    project.status = 'archived';
    endClaims(project.id);
    return HttpResponse.json<Project>(toProject(project, user));
  }),
];
