import { Navigate, Outlet, useLocation } from 'react-router-dom';

import { useQueryClient } from '@tanstack/react-query';
import { useMe, wasSignedOut } from '../../api/hooks/auth';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { CurrentUserContext } from './CurrentUser';
import styles from './RequireAuth.module.css';
import { toLoginState } from './redirect';

/**
 * Layout route for everything behind the login. Without a session it redirects to `/login`
 * and remembers the requested URL; this also covers a session that ends while the app is open,
 * because the query client clears the cached user on any 401. After a deliberate sign-out the
 * URL is not remembered.
 */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();
  const queryClient = useQueryClient();

  if (me.isPending) {
    return (
      <main className={styles.page}>
        <LoadingState label="Checking your session…" />
      </main>
    );
  }
  if (me.isError) {
    return (
      <main className={styles.page}>
        <ErrorState
          title="Could not check your session"
          error={me.error}
          onRetry={() => void me.refetch()}
          retrying={me.isFetching}
        />
      </main>
    );
  }
  if (me.data === null) {
    const state = wasSignedOut(queryClient) ? null : toLoginState(location);
    return <Navigate to="/login" replace state={state} />;
  }
  return (
    <CurrentUserContext.Provider value={me.data}>
      <Outlet />
    </CurrentUserContext.Provider>
  );
}
