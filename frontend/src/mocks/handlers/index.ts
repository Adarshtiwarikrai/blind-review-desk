import { authHandlers } from './auth';
import { healthHandlers } from './health';
import { memberHandlers } from './members';
import { projectHandlers } from './projects';

/** Every mock handler, used by the browser worker (dev) and the Node server (tests). */
export const handlers = [...healthHandlers, ...authHandlers, ...projectHandlers, ...memberHandlers];
