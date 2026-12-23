import { useRef, useState } from 'react';

import {
  useChangeMemberRole,
  useMembers,
  useRemoveMember,
  type Member,
} from '../../api/hooks/members';
import type { Role } from '../../api/types';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState, errorMessage } from '../../components/ErrorState';
import { formatDate } from '../../components/format';
import { Select } from '../../components/inputs';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { Table, type Column } from '../../components/Table';
import { useToast } from '../../components/Toast';
import { useCurrentUser } from '../auth/CurrentUser';
import { canManage } from '../projects/access';
import { ROLE_LABEL } from '../projects/labels';
import { useProjectContext } from '../projects/ProjectLayout';
import { AddMemberForm } from './AddMemberForm';
import styles from './MembersPage.module.css';

const ROLES: Role[] = ['owner', 'reviewer', 'adjudicator'];

export function MembersPage() {
  const project = useProjectContext();
  const user = useCurrentUser();
  const manages = canManage(project, user);
  const members = useMembers(project.id);
  const changeRole = useChangeMemberRole(project.id);
  const removeMember = useRemoveMember(project.id);
  const showToast = useToast();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

  function onRoleChange(member: Member, role: Role) {
    changeRole.mutate(
      { userId: member.user_id, role },
      {
        onSuccess: () =>
          showToast({
            tone: 'success',
            message: `${member.display_name} is now ${ROLE_LABEL[role].toLowerCase()}.`,
          }),
        // The select shows server state, so it falls back to the old role by itself.
        onError: (error) => showToast({ tone: 'error', message: errorMessage(error) }),
      },
    );
  }

  function closeRemoveDialog() {
    setRemoving(null);
    removeMember.reset();
  }

  function confirmRemove(member: Member) {
    removeMember.mutate(member.user_id, {
      onSuccess: () => {
        setRemoving(null);
        showToast({ tone: 'success', message: `${member.display_name} removed.` });
        // The button that opened the dialog is gone with its row; keep focus on the page.
        headingRef.current?.focus();
      },
    });
  }

  const columns: Column<Member>[] = [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      cell: (member) => (
        <>
          {member.display_name}
          {member.user_id === user.id && <span className={styles.you}> (you)</span>}
        </>
      ),
    },
    { key: 'email', header: 'Email', cell: (member) => member.email },
    {
      key: 'role',
      header: 'Role',
      cell: (member) =>
        manages ? (
          <Select
            className={styles.roleSelect}
            aria-label={`Role of ${member.display_name}`}
            value={member.role}
            disabled={changeRole.isPending}
            onChange={(event) => {
              const role = ROLES.find((candidate) => candidate === event.target.value);
              if (role) onRoleChange(member, role);
            }}
          >
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABEL[role]}
              </option>
            ))}
          </Select>
        ) : (
          ROLE_LABEL[member.role]
        ),
    },
    {
      key: 'added',
      header: 'Added',
      cell: (member) => <time dateTime={member.added_at}>{formatDate(member.added_at)}</time>,
    },
    ...(manages
      ? [
          {
            key: 'actions',
            header: <span className="visually-hidden">Actions</span>,
            align: 'end',
            cell: (member) => (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${member.display_name}`}
                onClick={() => setRemoving(member)}
              >
                Remove
              </Button>
            ),
          } satisfies Column<Member>,
        ]
      : []),
  ];

  return (
    <section className={styles.page}>
      <PageHeading
        ref={headingRef}
        level={2}
        description={
          manages
            ? 'Owners manage the project, reviewers score items, adjudicators settle disagreements.'
            : 'Everyone who can see this project.'
        }
      >
        Members
      </PageHeading>

      {manages && <AddMemberForm projectId={project.id} />}

      {members.isPending ? (
        <LoadingState label="Loading members…" />
      ) : members.isError ? (
        <ErrorState
          title="Could not load the members"
          error={members.error}
          onRetry={() => void members.refetch()}
          retrying={members.isFetching}
        />
      ) : members.data.length === 0 ? (
        <EmptyState title="No members" description="This project has no members yet." />
      ) : (
        <Table
          caption="Project members"
          columns={columns}
          rows={members.data}
          rowKey={(member) => member.user_id}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        title={`Remove ${removing?.display_name ?? 'member'}?`}
        confirmLabel="Remove member"
        tone="danger"
        pending={removeMember.isPending}
        error={removeMember.error}
        onCancel={closeRemoveDialog}
        onConfirm={() => removing && confirmRemove(removing)}
      >
        <p>They lose access to this project. Reviews they have already submitted are kept.</p>
      </ConfirmDialog>
    </section>
  );
}
