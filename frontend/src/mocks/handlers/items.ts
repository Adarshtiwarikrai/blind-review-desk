import { http } from 'msw';

import { ITEM_STATUSES } from '../../api/hooks/items';
import type { ItemSummary } from '../../api/types';
import { db } from '../fixtures/db';
import type { MockItem } from '../fixtures/items';
import { paginate, projectAccess, validationError } from './support';

function toSummary(item: MockItem): ItemSummary {
  const {
    id,
    external_id,
    model_label,
    status,
    priority,
    reviews_needed,
    submitted_count,
    disagreement,
    prompt,
    created_at,
  } = item;
  return {
    id,
    external_id,
    model_label,
    status,
    priority,
    reviews_needed,
    submitted_count,
    disagreement,
    prompt_preview: prompt.slice(0, 200),
    created_at,
  };
}

export const itemHandlers = [
  http.get('*/api/v1/projects/:pid/items', ({ request, params }) => {
    const access = projectAccess(request, params.pid, ['owner', 'adjudicator']);
    if (access instanceof Response) return access;

    const query = new URL(request.url).searchParams;
    const status = query.get('status');
    if (status !== null && !ITEM_STATUSES.some((known) => known === status)) {
      return validationError([{ field: 'status', issue: 'Unknown status.' }]);
    }
    const modelLabel = query.get('model_label');
    const prefix = query.get('q');

    const rows = db.items
      .filter((item) => item.project_id === access.project.id)
      .filter((item) => status === null || item.status === status)
      .filter((item) => modelLabel === null || item.model_label === modelLabel)
      .filter((item) => prefix === null || item.external_id.startsWith(prefix))
      .sort((a, b) => a.id - b.id)
      .map(toSummary);
    return paginate(rows, request);
  }),
];
