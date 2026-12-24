import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useUpdateUser, type UpdateUserInput } from '../../api/hooks/users';
import type { User } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { TextInput } from '../../components/inputs';
import { AdminChoice } from './AdminChoice';
import styles from './UserDialogs.module.css';
import { displayName, password, PASSWORD_HINT } from './userSchema';

const schema = z.object({
  display_name: displayName,
  is_admin: z.boolean(),
  // Empty means "keep the password".
  password: z.union([z.literal(''), password]),
});

type EditUserForm = z.infer<typeof schema>;

interface EditUserDialogProps {
  /** The account to edit; `null` closes the dialog. */
  user: User | null;
  onClose: () => void;
  /** `changed` is false when the form was saved as it was: nothing was sent. */
  onSaved: (user: User, changed: { password: boolean; any: boolean }) => void;
}

export function EditUserDialog({ user, onClose, onSaved }: EditUserDialogProps) {
  return (
    <Dialog open={user !== null} title={user ? `Edit ${user.display_name}` : ''} onClose={onClose}>
      {user && <EditUserForm user={user} onClose={onClose} onSaved={onSaved} />}
    </Dialog>
  );
}

function EditUserForm({ user, onClose, onSaved }: EditUserDialogProps & { user: User }) {
  const update = useUpdateUser();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<EditUserForm>({
    resolver: zodResolver(schema),
    defaultValues: { display_name: user.display_name, is_admin: user.is_admin, password: '' },
  });
  const formError =
    update.isError && Object.keys(errors).length === 0 ? errorMessage(update.error) : null;

  function onValid(values: EditUserForm) {
    // Only what changed is sent: an untouched field must not overwrite someone else's edit.
    const input: UpdateUserInput = {};
    if (values.display_name !== user.display_name) input.display_name = values.display_name;
    if (values.is_admin !== user.is_admin) input.is_admin = values.is_admin;
    if (values.password !== '') input.password = values.password;
    const changed = { password: input.password !== undefined, any: Object.keys(input).length > 0 };
    if (!changed.any) {
      onSaved(user, changed);
      return;
    }
    update.mutate(
      { userId: user.id, input },
      {
        onSuccess: (saved) => onSaved(saved, changed),
        onError: (error) => {
          if (applyFieldErrors(error, setError, ['display_name', 'is_admin', 'password'])) return;
          if (isApiError(error) && error.code === 'cannot_demote_self') {
            setError('is_admin', { type: 'server', message: error.message }, { shouldFocus: true });
          }
        },
      },
    );
  }

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => void handleSubmit(onValid)(event)}
    >
      <p className={styles.lead}>{user.email}. The email of an account cannot be changed.</p>
      {formError !== null && (
        <Alert tone="error" role="alert">
          {formError}
        </Alert>
      )}
      <Field label="Name" error={errors.display_name?.message} required>
        {(control) => <TextInput {...control} autoComplete="off" {...register('display_name')} />}
      </Field>
      <AdminChoice error={errors.is_admin?.message} {...register('is_admin')} />
      <Field
        label="New password"
        hint={`Leave empty to keep the current password. ${PASSWORD_HINT}`}
        error={errors.password?.message}
      >
        {(control) => (
          <TextInput
            {...control}
            type="password"
            autoComplete="new-password"
            {...register('password')}
          />
        )}
      </Field>
      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={update.isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}
