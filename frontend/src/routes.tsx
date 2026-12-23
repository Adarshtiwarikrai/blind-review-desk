import type { RouteObject } from 'react-router-dom';

import { ScaffoldHome } from './components/ScaffoldHome';

export const routes: RouteObject[] = [{ path: '*', element: <ScaffoldHome /> }];
