import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { isApiError } from '../../api/errors';
import { useArchiveProject, useUpdateProject } from '../../api/hooks/projects';
import type { Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { Checkbox, TextArea, TextInput } from '../../components/inputs';
import { PageHeading } from '../../components/PageHeading';
import { useToast } from '../../components/Toast';
import { OwnerOnly } from './OwnerOnly';
import { useProjectContext } from './ProjectLayout';
import styles from './ProjectSettingsPage.module.css';
import { hasAtMostDecimals, projectDescription, projectName } from './projectSchema';

const wholeNumber = (min: number, max: number) =>
  z
    .number({ invalid_type_error: 'Enter a whole number.' })
    .int('Enter a whole number.')
    .min(min, `Enter a number from ${min} to ${max}.`)
    .max(max, `Enter a number from ${min} to ${max}.`);

/** Ranges mirror the check constraints of `projects` in docs/SPEC.md section 3.3. */
const schema = z.object({
  name: projectName,
  description: projectDescription,
  reviews_per_item: wholeNumber(1, 5),
  lease_minutes: wholeNumber(5, 240),
  adjudication_threshold: z
    .number({ invalid_type_error: 'Enter a number from 0 to 1.' })
    .min(0, 'Enter a number from 0 to 1.')
    .max(1, 'Enter a number from 0 to 1.')
    .refine((value) => hasAtMostDecimals(value, 3), 'Enter at most 3 decimals.'),
  blind_model_labels: z.boolean(),
});

type SettingsForm = z.infer<typeof schema>;

const FIELDS = [
  'name',
  'description',
  'reviews_per_item',
  'lease_minutes',
  'adjudication_threshold',
  'blind_model_labels',
] as const;

function toForm(project: Project): SettingsForm {
  return {
    name: project.name,
    description: project.description,
    reviews_per_item: project.reviews_per_item,
    lease_minutes: project.lease_minutes,
    adjudication_threshold: project.adjudication_threshold,
    blind_model_labels: project.blind_model_labels,
  };
}

export function ProjectSettingsPage() {
  return (
    <section className={styles.page}>
      <PageHeading level={2} description="Name, description and how reviews are handed out.">
        Settings
      </PageHeading>
      <OwnerOnly>
        <SettingsForm />
        <ArchiveSection />
      </OwnerOnly>
    </section>
  );
}

function SettingsForm() {
  const project = useProjectContext();
  const update = useUpdateProject(project.id);
  const showToast = useToast();
  const isDraft = project.status === 'draft';
  // An archived project is read-only (the API answers 409 project_archived): the settings are
  // shown as they were, and nothing here can be changed or sent.
  const isArchived = project.status === 'archived';

  const {
    register,
    handleSubmit,
    setError,
    reset,
    formState: { errors },
  } = useForm<SettingsForm>({ resolver: zodResolver(schema), defaultValues: toForm(project) });
  const formError =
    update.isError && Object.keys(errors).length === 0 ? errorMessage(update.error) : null;

  function onValid({ reviews_per_item, ...rest }: SettingsForm) {
    // The API rejects `reviews_per_item` once the project has left draft, so it is not sent then.
    if (isArchived) return;
    update.mutate(isDraft ? { ...rest, reviews_per_item } : rest, {
      onSuccess: (saved) => {
        reset(toForm(saved));
        showToast({ tone: 'success', message: 'Settings saved.' });
      },
      onError: (error) => {
        if (applyFieldErrors(error, setError, FIELDS)) return;
        if (isApiError(error) && error.code === 'project_name_taken') {
          setError('name', { type: 'server', message: error.message }, { shouldFocus: true });
        }
      },
    });
  }

  return (
    <form
      className={styles.form}
      noValidate
      aria-label="Project settings"
      onSubmit={(event) => void handleSubmit(onValid)(event)}
    >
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
        {(control) => (
          <TextInput {...control} autoComplete="off" disabled={isArchived} {...register('name')} />
        )}
      </Field>
      <Field label="Description" error={errors.description?.message}>
        {(control) => <TextArea {...control} disabled={isArchived} {...register('description')} />}
      </Field>

      <div className={styles.row}>
        <Field
          label="Reviews per item"
          hint={
            isDraft
              ? '1 to 5. Fixed once the project is published.'
              : 'Fixed since the project was published.'
          }
          error={errors.reviews_per_item?.message}
          required
        >
          {(control) => (
            <TextInput
              {...control}
              type="number"
              inputMode="numeric"
              min={1}
              max={5}
              disabled={!isDraft}
              {...register('reviews_per_item', { valueAsNumber: true })}
            />
          )}
        </Field>
        <Field
          label="Lease (minutes)"
          hint="5 to 240. How long a claimed item is reserved for its reviewer."
          error={errors.lease_minutes?.message}
          required
        >
          {(control) => (
            <TextInput
              {...control}
              type="number"
              inputMode="numeric"
              min={5}
              max={240}
              disabled={isArchived}
              {...register('lease_minutes', { valueAsNumber: true })}
            />
          )}
        </Field>
        <Field
          label="Adjudication threshold"
          hint="0 to 1. Items whose disagreement is above this go to an adjudicator."
          error={errors.adjudication_threshold?.message}
          required
        >
          {(control) => (
            <TextInput
              {...control}
              type="number"
              inputMode="decimal"
              min={0}
              max={1}
              step={0.05}
              disabled={isArchived}
              {...register('adjudication_threshold', { valueAsNumber: true })}
            />
          )}
        </Field>
      </div>

      <Checkbox
        label="Hide model labels from reviewers (blind review)"
        disabled={isArchived}
        {...register('blind_model_labels')}
      />

      {!isArchived && (
        <div>
          <Button type="submit" variant="primary" loading={update.isPending}>
            Save settings
          </Button>
        </div>
      )}
    </form>
  );
}

function ArchiveSection() {
  const project = useProjectContext();
  const archive = useArchiveProject(project.id);
  const showToast = useToast();
  const [confirming, setConfirming] = useState(false);

  if (project.status === 'draft') return null;
  if (project.status === 'archived') {
    return (
      <Alert tone="info">
        This project is archived and read-only. Its settings, rubric, items and reviews can no
        longer be changed; who has access still can, under Members.
      </Alert>
    );
  }

  function close() {
    setConfirming(false);
    archive.reset();
  }

  return (
    <div className={styles.danger}>
      <div>
        <h3 className={styles.subheading}>Archive project</h3>
        <p className={styles.muted}>
          Makes the project read-only. Reviewing stops: nobody can claim an item any more, and
          reviews that are in progress end unsubmitted. Results stay available. This cannot be
          undone.
        </p>
      </div>
      <Button variant="danger" onClick={() => setConfirming(true)}>
        Archive project
      </Button>
      <ConfirmDialog
        open={confirming}
        title={`Archive “${project.name}”?`}
        confirmLabel="Archive project"
        tone="danger"
        pending={archive.isPending}
        error={archive.error}
        onCancel={close}
        onConfirm={() =>
          archive.mutate(undefined, {
            onSuccess: () => {
              setConfirming(false);
              showToast({ tone: 'success', message: 'Project archived.' });
            },
          })
        }
      >
        <p>Reviewers will no longer be able to claim items. This cannot be undone here.</p>
      </ConfirmDialog>
    </div>
  );
}
