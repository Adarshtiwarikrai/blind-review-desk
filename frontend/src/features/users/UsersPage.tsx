import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';

import { useUsers } from '../../api/hooks/users';
import type { User } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { TextInput } from '../../components/inputs';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { Pagination } from '../../components/Pagination';
import { Table, type Column } from '../../components/Table';
import { useToast } from '../../components/Toast';
import { usePageTitle } from '../../components/usePageTitle';
import { useCurrentUser } from '../auth/CurrentUser';
import { CreateUserDialog } from './CreateUserDialog';
import { EditUserDialog } from './EditUserDialog';
import styles from './UsersPage.module.css';

/** User administration. Administrators only: anyone else gets a note, and no request is made. */
export function UsersPage() {
  usePageTitle('Users');
  const me = useCurrentUser();

  if (!me.is_admin) {
    return (
      <div className={styles.page}>
        <PageHeading>Users</PageHeading>
        <Alert tone="info">
          You do not have access to this page (403). Only administrators manage user accounts.
        </Alert>
      </div>
    );
  }
  return <UserAdministration me={me} />;
}

function UserAdministration({ me }: { me: User }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const users = useUsers(q, true);
  const showToast = useToast();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  // The field follows the address (back, forward, "Show all") without losing focus.
  useEffect(() => {
    if (searchRef.current) searchRef.current.value = q;
  }, [q]);

  function showAll() {
    setParams({}, { replace: true });
    // The button goes away with the search; focus moves to the field it cleared.
    searchRef.current?.focus();
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = searchRef.current?.value.trim() ?? '';
    setParams(next === '' ? {} : { q: next }, { replace: true });
  }

  const columns: Column<User>[] = [
    {
      key: 'name',
      header: 'Name',
      rowHeader: true,
      cell: (user) => (
        <>
          {user.display_name}
          {user.id === me.id && <span> (you)</span>}
        </>
      ),
    },
    { key: 'email', header: 'Email', cell: (user) => user.email },
    {
      key: 'access',
      header: 'Access',
      cell: (user) => (user.is_admin ? <Badge tone="info">Administrator</Badge> : 'User'),
    },
    {
      key: 'actions',
      header: <span className="visually-hidden">Actions</span>,
      align: 'end',
      cell: (user) => (
        <Button size="sm" aria-label={`Edit ${user.display_name}`} onClick={() => setEditing(user)}>
          Edit
        </Button>
      ),
    },
  ];

  const rows = users.data?.pages.flatMap((page) => page.items);

  return (
    <div className={styles.page}>
      <PageHeading
        description="Every account that can sign in. Roles in a project are given on its Members page."
        actions={
          <Button variant="primary" onClick={() => setCreating(true)}>
            New user
          </Button>
        }
      >
        Users
      </PageHeading>

      <form className={styles.search} role="search" onSubmit={search}>
        <Field
          className={styles.searchField}
          label="Search users"
          hint="Finds emails and names that start with what you enter."
        >
          {(control) => (
            <TextInput
              {...control}
              ref={searchRef}
              type="search"
              defaultValue={q}
              autoComplete="off"
            />
          )}
        </Field>
        <Button type="submit">Search</Button>
        {q !== '' && <Button onClick={showAll}>Show all</Button>}
      </form>

      {rows === undefined ? (
        users.isPending ? (
          <LoadingState label="Loading users…" />
        ) : (
          <ErrorState
            title="Could not load the users"
            error={users.error}
            onRetry={() => void users.refetch()}
            retrying={users.isFetching}
          />
        )
      ) : rows.length === 0 ? (
        <EmptyState
          title="No users found"
          description={
            q === ''
              ? 'There are no accounts yet.'
              : `No email or name starts with “${q}”. The search does not look inside words.`
          }
        />
      ) : (
        <>
          <Table caption="Users" columns={columns} rows={rows} rowKey={(user) => user.id} />
          <Pagination
            count={rows.length}
            noun={['user', 'users']}
            hasMore={users.hasNextPage}
            loadingMore={users.isFetchingNextPage}
            loadMoreError={users.isFetchNextPageError ? users.error : undefined}
            onLoadMore={() => void users.fetchNextPage()}
          />
        </>
      )}

      <CreateUserDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(user) => {
          setCreating(false);
          showToast({ tone: 'success', message: `Account for ${user.display_name} created.` });
        }}
      />
      <EditUserDialog
        user={editing}
        onClose={() => setEditing(null)}
        onSaved={(user, changed) => {
          setEditing(null);
          showToast({
            tone: 'success',
            message: !changed.any
              ? 'Nothing to save: no field was changed.'
              : changed.password
                ? `${user.display_name} saved. The new password works from now on.`
                : `${user.display_name} saved.`,
          });
        }}
      />
    </div>
  );
}
