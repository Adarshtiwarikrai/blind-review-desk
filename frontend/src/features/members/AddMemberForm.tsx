import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useAddMember } from '../../api/hooks/members';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { Select, TextInput } from '../../components/inputs';
import { useToast } from '../../components/Toast';
import { ROLE_LABEL } from '../projects/labels';
import styles from './AddMemberForm.module.css';

const schema = z.object({
  email: z.string().trim().min(1, 'Enter an email address.').email('Enter a valid email address.'),
  role: z.enum(['owner', 'reviewer', 'adjudicator']),
});

type AddMemberValues = z.infer<typeof schema>;

/** Errors that concern the address typed in, worded for the person who typed it. */
const EMAIL_ERRORS: Record<string, string> = {
  user_not_found: 'No account uses this email address. An administrator has to create it first.',
  already_member: 'This person is already a member of the project.',
};

export function AddMemberForm({ projectId }: { projectId: number }) {
  const addMember = useAddMember(projectId);
  const showToast = useToast();
  const {
    register,
    handleSubmit,
    setError,
    setFocus,
    reset,
    formState: { errors },
  } = useForm<AddMemberValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', role: 'reviewer' },
  });
  const formError =
    addMember.isError && Object.keys(errors).length === 0 ? errorMessage(addMember.error) : null;

  function onValid(values: AddMemberValues) {
    addMember.mutate(values, {
      onSuccess: (member) => {
        showToast({
          tone: 'success',
          message: `${member.display_name} added as ${ROLE_LABEL[member.role].toLowerCase()}.`,
        });
        // Ready for the next address without reaching for the mouse. Focus first: `reset`
        // forgets the field refs until the next render.
        setFocus('email');
        reset();
      },
      onError: (error) => {
        if (applyFieldErrors(error, setError, ['email', 'role'])) return;
        const message = isApiError(error) ? EMAIL_ERRORS[error.code] : undefined;
        if (message !== undefined) {
          setError('email', { type: 'server', message }, { shouldFocus: true });
        }
      },
    });
  }

  return (
    <form
      className={styles.form}
      noValidate
      aria-label="Add member"
      onSubmit={(event) => void handleSubmit(onValid)(event)}
    >
      <h3 className={styles.title}>Add a member</h3>
      {formError !== null && (
        <Alert tone="error" role="alert" className={styles.wide}>
          {formError}
        </Alert>
      )}
      <Field
        label="Email"
        hint="The address of an existing account."
        error={errors.email?.message}
        required
      >
        {(control) => (
          <TextInput {...control} type="email" autoComplete="off" {...register('email')} />
        )}
      </Field>
      <Field label="Role" hint="Can be changed later." error={errors.role?.message} required>
        {(control) => (
          <Select {...control} {...register('role')}>
            <option value="reviewer">{ROLE_LABEL.reviewer}</option>
            <option value="adjudicator">{ROLE_LABEL.adjudicator}</option>
            <option value="owner">{ROLE_LABEL.owner}</option>
          </Select>
        )}
      </Field>
      <Button type="submit" variant="primary" loading={addMember.isPending}>
        Add member
      </Button>
    </form>
  );
}
