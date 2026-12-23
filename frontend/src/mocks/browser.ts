import { setupWorker } from 'msw/browser';

import { handlers } from './handlers';

/** Started from `main.tsx` when `VITE_API_MOCK=1`. */
export const worker = setupWorker(...handlers);
