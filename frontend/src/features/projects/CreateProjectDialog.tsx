import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useCreateProject } from '../../api/hooks/projects';
import type { Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { TextArea, TextInput } from '../../components/inputs';
import styles from './CreateProjectDialog.module.css';
import { projectDescription, projectName } from './projectSchema';

const schema = z.object({ name: projectName, description: projectDescription });

type CreateProjectForm = z.infer<typeof schema>;

interface CreateProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
}

export function CreateProjectDialog({ open, onClose, onCreated }: CreateProjectDialogProps) {
  return (
    <Dialog open={open} title="New project" onClose={onClose}>
      <CreateProjectForm onClose={onClose} onCreated={onCreated} />
    </Dialog>
  );
}

/** Mounted only while the dialog is open, so every opening starts with an empty form. */
function CreateProjectForm({ onClose, onCreated }: Omit<CreateProjectDialogProps, 'open'>) {
  const create = useCreateProject();
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<CreateProjectForm>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', description: '' },
  });
  const formError =
    create.isError && Object.keys(errors).length === 0 ? errorMessage(create.error) : null;

  function onValid(values: CreateProjectForm) {
    create.mutate(values, {
      onSuccess: onCreated,
      onError: (error) => {
        if (applyFieldErrors(error, setError, ['name', 'description'])) return;
        // Names are unique; a conflict on create can only be about the name.
        if (isApiError(error) && error.status === 409) {
          setError('name', { type: 'server', message: error.message }, { shouldFocus: true });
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
        The project starts as a draft and you become its owner. Reviewing starts once you have
        defined a rubric and published it.
      </p>
      {formError !== null && (
        <Alert tone="error" role="alert">
          {formError}
        </Alert>
      )}
      <Field
        label="Name"
        hint="3 to 80 characters. Must be unique."
        error={errors.name?.message}
        required
      >
        {(control) => <TextInput {...control} autoComplete="off" {...register('name')} />}
      </Field>
      <Field
        label="Description"
        hint="Optional. What is being evaluated and why."
        error={errors.description?.message}
      >
        {(control) => <TextArea {...control} {...register('description')} />}
      </Field>
      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={create.isPending}>
          Create project
        </Button>
      </div>
    </form>
  );
}
