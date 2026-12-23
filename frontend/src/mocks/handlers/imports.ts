import { http, HttpResponse } from 'msw';

import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_LINES,
  IMPORT_MAX_LISTED_ERRORS,
} from '../../api/hooks/imports';
import type { ImportBatch, ImportLineError, ImportReport } from '../../api/types';
import { db, nextId } from '../fixtures/db';
import type { MockBatch, MockItem } from '../fixtures/items';
import { apiError, paginate, projectAccess, validationError } from './support';

type ImportLine = Pick<
  MockItem,
  'external_id' | 'prompt' | 'response' | 'model_label' | 'metadata' | 'priority'
>;

const TEXT_LIMITS = {
  external_id: 120,
  prompt: 20_000,
  response: 20_000,
  model_label: 60,
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validate one parsed line against the import line schema of docs/SPEC.md section 3.4. */
function lineErrors(line: number, value: unknown): ImportLineError[] {
  if (!isRecord(value)) return [{ line, field: '', issue: 'Must be a JSON object.' }];
  const errors: ImportLineError[] = [];

  for (const [field, max] of Object.entries(TEXT_LIMITS)) {
    const text = value[field];
    if (typeof text !== 'string') {
      errors.push({ line, field, issue: 'Required; must be a string.' });
    } else if (text.length < 1 || text.length > max) {
      errors.push({ line, field, issue: `Must be between 1 and ${max} characters.` });
    }
  }
  if ('metadata' in value) {
    if (!isRecord(value.metadata)) {
      errors.push({ line, field: 'metadata', issue: 'Must be an object.' });
    } else if (JSON.stringify(value.metadata).length > 2048) {
      errors.push({ line, field: 'metadata', issue: 'Must be at most 2 KB when serialised.' });
    }
  }
  if ('priority' in value) {
    const { priority } = value;
    if (
      typeof priority !== 'number' ||
      !Number.isInteger(priority) ||
      priority < -100 ||
      priority > 100
    ) {
      errors.push({ line, field: 'priority', issue: 'Must be a whole number from -100 to 100.' });
    }
  }
  return errors;
}

function toBatch(batch: MockBatch): ImportBatch {
  const { id, filename, total_lines, accepted, rejected, uploaded_by, created_at } = batch;
  return { id, filename, total_lines, accepted, rejected, uploaded_by, created_at };
}

export const importHandlers = [
  http.post('*/api/v1/projects/:pid/imports', async ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const { project } = access;
    if (project.status === 'archived') {
      return apiError(
        409,
        'project_archived',
        'Items cannot be imported into an archived project.',
      );
    }

    const mode = new URL(request.url).searchParams.get('mode') ?? 'strict';
    if (mode !== 'strict' && mode !== 'skip_invalid') {
      return validationError([{ field: 'mode', issue: 'Must be strict or skip_invalid.' }]);
    }
    const file = (await request.formData()).get('file');
    if (!(file instanceof File)) {
      return validationError([{ field: 'file', issue: 'Attach a JSONL file.' }]);
    }
    if (file.size > IMPORT_MAX_BYTES) {
      return apiError(413, 'file_too_large', 'The file is larger than 5 MB.');
    }

    const lines = (await file.text()).split('\n').map((line) => line.replace(/\r$/, ''));
    if (lines[lines.length - 1] === '') lines.pop();
    if (lines.length > IMPORT_MAX_LINES) {
      return apiError(413, 'too_many_lines', `The file has more than ${IMPORT_MAX_LINES} lines.`);
    }

    const errors: ImportLineError[] = [];
    const rejectedLines = new Set<number>();
    const accepted: ImportLine[] = [];
    const seen = new Set(
      db.items.filter((item) => item.project_id === project.id).map((item) => item.external_id),
    );
    lines.forEach((text, index) => {
      const line = index + 1;
      let value: unknown;
      let found: ImportLineError[];
      try {
        value = JSON.parse(text);
        found = lineErrors(line, value);
      } catch {
        found = [{ line, field: '', issue: 'Not valid JSON.' }];
      }
      if (found.length === 0 && isRecord(value) && seen.has(String(value.external_id))) {
        found = [{ line, field: 'external_id', issue: 'Duplicate external_id.' }];
      }
      if (found.length > 0) {
        errors.push(...found);
        rejectedLines.add(line);
        return;
      }
      const item = value as ImportLine;
      seen.add(item.external_id);
      accepted.push(item);
    });

    const report: ImportReport = {
      batch_id: null,
      total_lines: lines.length,
      accepted: accepted.length,
      rejected: rejectedLines.size,
      errors: errors.slice(0, IMPORT_MAX_LISTED_ERRORS),
    };
    if (mode === 'strict' && rejectedLines.size > 0) {
      return HttpResponse.json<ImportReport>({ ...report, accepted: 0 }, { status: 422 });
    }

    const batch: MockBatch = {
      id: nextId(),
      project_id: project.id,
      filename: file.name,
      total_lines: report.total_lines,
      accepted: report.accepted,
      rejected: report.rejected,
      uploaded_by: { id: access.user.id, display_name: access.user.display_name },
      created_at: new Date().toISOString(),
    };
    db.batches.push(batch);
    for (const line of accepted) {
      db.items.push({
        id: nextId(),
        project_id: project.id,
        batch_id: batch.id,
        external_id: line.external_id,
        prompt: line.prompt,
        response: line.response,
        model_label: line.model_label,
        metadata: line.metadata ?? {},
        priority: line.priority ?? 0,
        reviews_needed: project.reviews_per_item,
        slots_taken: 0,
        submitted_count: 0,
        status: 'open',
        disagreement: null,
        created_at: batch.created_at,
      });
    }
    return HttpResponse.json<ImportReport>({ ...report, batch_id: batch.id }, { status: 201 });
  }),

  http.get('*/api/v1/projects/:pid/imports', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner']);
    if (access instanceof Response) return access;
    const batches = db.batches
      .filter((batch) => batch.project_id === access.project.id)
      .sort((a, b) => b.id - a.id)
      .map(toBatch);
    return paginate(batches, request);
  }),
];
