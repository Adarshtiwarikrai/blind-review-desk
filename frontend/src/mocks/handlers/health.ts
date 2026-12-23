import { http, HttpResponse } from 'msw';

import type { Health } from '../../api/types';

export const healthHandlers = [
  http.get('*/api/v1/healthz', () => HttpResponse.json<Health>({ status: 'ok' })),
];
