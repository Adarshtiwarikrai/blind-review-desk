import { AppShell } from '../../components/AppShell';
import { AccountMenu } from '../auth/AccountMenu';
import { useCurrentUser } from '../auth/CurrentUser';

/** The frame of every signed-in page. "Users" is in the navigation for administrators only. */
export function SignedInShell() {
  const user = useCurrentUser();
  const navigation = [
    { to: '/projects', label: 'Projects' },
    ...(user.is_admin ? [{ to: '/users', label: 'Users' }] : []),
  ];
  return <AppShell navigation={navigation} account={<AccountMenu />} />;
}
