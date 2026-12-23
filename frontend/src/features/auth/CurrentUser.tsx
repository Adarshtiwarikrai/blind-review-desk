import { createContext, useContext } from 'react';

import type { Me } from '../../api/hooks/auth';

export const CurrentUserContext = createContext<Me | null>(null);

/** The signed-in user. Only valid below `RequireAuth`, which guarantees there is one. */
export function useCurrentUser(): Me {
  const user = useContext(CurrentUserContext);
  if (!user) throw new Error('useCurrentUser must be used below <RequireAuth>');
  return user;
}
