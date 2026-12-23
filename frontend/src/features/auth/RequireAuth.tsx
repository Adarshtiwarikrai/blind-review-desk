import { Navigate, Outlet, useLocation } from 'react-router-dom';

import { useMe } from '../../api/hooks/auth';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { CurrentUserContext } from './CurrentUser';
import styles from './RequireAuth.module.css';
import { toLoginState } from './redirect';

/**
 * Layout route for everything behind the login. Without a session it redirects to `/login`
 * and remembers the requested URL; this also covers a session that ends while the app is open,
 * because the query client clears the cached user on any 401.
 */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();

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
    return <Navigate to="/login" replace state={toLoginState(location)} />;
  }
  return (
    <CurrentUserContext.Provider value={me.data}>
      <Outlet />
    </CurrentUserContext.Provider>
  );
}
