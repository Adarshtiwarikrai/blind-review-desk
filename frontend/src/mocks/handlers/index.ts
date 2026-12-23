import { authHandlers } from './auth';
import { healthHandlers } from './health';

/** Every mock handler, used by the browser worker (dev) and the Node server (tests). */
export const handlers = [...healthHandlers, ...authHandlers];
