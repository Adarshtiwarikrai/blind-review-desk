import type { ReactNode } from 'react';

import { Alert } from '../../components/Alert';
import { useCurrentUser } from '../auth/CurrentUser';
import { canManage } from './access';
import { useProjectContext } from './ProjectLayout';

/**
 * Renders its children for project owners (and admins). Anyone else who opens an owner-only
 * section by URL gets an explanation instead of controls the API would reject.
 */
export function OwnerOnly({ children }: { children: ReactNode }) {
  const project = useProjectContext();
  const user = useCurrentUser();

  if (!canManage(project, user)) {
    return <Alert tone="info">Only owners of this project can use this section.</Alert>;
  }
  return <>{children}</>;
}
