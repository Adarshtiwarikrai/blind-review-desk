import { setupServer } from 'msw/node';

import { handlers } from './handlers';

/** Started for every test file from `src/test/setup.ts`. */
export const server = setupServer(...handlers);
