import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useCreateUser } from '../../api/hooks/users';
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
import { displayName, email, password, PASSWORD_HINT } from './userSchema';

const schema = z.object({ email, display_name: displayName, password, is_admin: z.boolean() });

type CreateUserForm = z.infer<typeof schema>;

interface CreateUserDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (user: User) => void;
}

export function CreateUserDialog({ open, onClose, onCreated }: CreateUserDialogProps) {
  return (
    <Dialog open={open} title="New user" onClose={onClose}>
      <CreateUserForm onClose={onClose} onCreated={onCreated} />
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so every opening starts with an empty form. */
function CreateUserForm({ onClose, onCreated }: Omit<CreateUserDialogProps, 'open'>) {
  const create = useCreateUser();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateUserForm>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', display_name: '', password: '', is_admin: false },
  });
  const formError =
    create.isError && Object.keys(errors).length === 0 ? errorMessage(create.error) : null;

  function onValid(values: CreateUserForm) {
    create.mutate(values, {
      onSuccess: onCreated,
      onError: (error) => {
        if (applyFieldErrors(error, setError, ['email', 'display_name', 'password', 'is_admin'])) {
          return;
        }
        if (isApiError(error) && error.code === 'email_taken') {
          setError('email', { type: 'server', message: error.message }, { shouldFocus: true });
        }
      },
    });
  }

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => void handleSubmit(onValid)(event)}
    >
      <p className={styles.lead}>
        The account can sign in at once. Add it to a project to give it something to do there.
      </p>
      {formError !== null && (
        <Alert tone="error" role="alert">
          {formError}
        </Alert>
      )}
      <Field
        label="Email"
        hint="Used to sign in. Must be unique."
        error={errors.email?.message}
        required
      >
        {(control) => (
          <TextInput {...control} type="email" autoComplete="off" {...register('email')} />
        )}
      </Field>
      <Field
        label="Name"
        hint="Shown to other users."
        error={errors.display_name?.message}
        required
      >
        {(control) => <TextInput {...control} autoComplete="off" {...register('display_name')} />}
      </Field>
      <Field label="Password" hint={PASSWORD_HINT} error={errors.password?.message} required>
        {(control) => (
          <TextInput
            {...control}
            type="password"
            autoComplete="new-password"
            {...register('password')}
          />
        )}
      </Field>
      <AdminChoice error={errors.is_admin?.message} {...register('is_admin')} />
      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={create.isPending}>
          Create user
        </Button>
      </div>
    </form>
  );
}
