import { useLogout } from '../../api/hooks/auth';
import { Button } from '../../components/Button';
import { errorMessage } from '../../components/ErrorState';
import { useToast } from '../../components/Toast';
import styles from './AccountMenu.module.css';
import { useCurrentUser } from './CurrentUser';

/** Header entry that names the signed-in user and signs them out. */
export function AccountMenu() {
  const user = useCurrentUser();
  const logout = useLogout();
  const showToast = useToast();

  function signOut() {
    logout.mutate(undefined, {
      onError: (error) => showToast({ tone: 'error', message: errorMessage(error) }),
    });
  }

  return (
    <>
      <span className={styles.name}>
        <span className="visually-hidden">Signed in as </span>
        {user.display_name}
      </span>
      <Button size="sm" loading={logout.isPending} onClick={signOut}>
        Sign out
      </Button>
    </>
  );
}
