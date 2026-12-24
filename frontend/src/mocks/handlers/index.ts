import { assignmentHandlers } from './assignments';
import { authHandlers } from './auth';
import { criteriaHandlers } from './criteria';
import { healthHandlers } from './health';
import { importHandlers } from './imports';
import { itemHandlers } from './items';
import { memberHandlers } from './members';
import { projectHandlers } from './projects';
import { queueHandlers } from './queue';
import { userHandlers } from './users';

/** Every mock handler, used by the browser worker (dev) and the Node server (tests). */
export const handlers = [
  ...healthHandlers,
  ...authHandlers,
  ...projectHandlers,
  ...memberHandlers,
  ...criteriaHandlers,
  ...importHandlers,
  ...itemHandlers,
  ...queueHandlers,
  ...assignmentHandlers,
  ...userHandlers,
];
