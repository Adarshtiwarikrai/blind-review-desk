import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { useUpdateCriterionWording, type CriterionWording } from '../../api/hooks/criteria';
import type { Criterion } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { applyFieldErrors } from '../../components/formErrors';
import { TextArea, TextInput } from '../../components/inputs';
import styles from './CriterionWordingDialog.module.css';

// The limits of `CriterionUpdate` in docs/openapi.json, the same as in the rubric editor.
const schema = z.object({
  title: z.string().trim().min(1, 'Enter a title.').max(200, 'Enter at most 200 characters.'),
  description: z.string().max(2000, 'Enter at most 2000 characters.'),
});

type WordingForm = z.infer<typeof schema>;

interface CriterionWordingDialogProps {
  projectId: number;
  /** The criterion to reword; `null` closes the dialog. */
  criterion: Criterion | null;
  onClose: () => void;
  /** `changed` is false when the form was saved as it was: nothing was sent. */
  onSaved: (criterion: Criterion, changed: boolean) => void;
}

/**
 * Title and description of a criterion in a published project. Reviews already refer to its
 * key, scale and weight, so those stay as they are; the wording can still be made clearer.
 */
export function CriterionWordingDialog({
  projectId,
  criterion,
  onClose,
  onSaved,
}: CriterionWordingDialogProps) {
  return (
    <Dialog
      open={criterion !== null}
      title={criterion ? `Edit wording of ${criterion.title}` : ''}
      onClose={onClose}
    >
      {criterion && (
        <WordingForm
          projectId={projectId}
          criterion={criterion}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </Dialog>
  );
}

function WordingForm({
  projectId,
  criterion,
  onClose,
  onSaved,
}: CriterionWordingDialogProps & { criterion: Criterion }) {
  const update = useUpdateCriterionWording(projectId);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<WordingForm>({
    resolver: zodResolver(schema),
    defaultValues: { title: criterion.title, description: criterion.description },
  });
  const formError =
    update.isError && Object.keys(errors).length === 0 ? errorMessage(update.error) : null;

  function onValid(values: WordingForm) {
    // Only what changed is sent: the other field may have been edited by another owner since.
    const wording: CriterionWording = {};
    if (values.title !== criterion.title) wording.title = values.title;
    if (values.description !== criterion.description) wording.description = values.description;
    if (Object.keys(wording).length === 0) {
      onSaved(criterion, false);
      return;
    }
    update.mutate(
      { criterionId: criterion.id, wording },
      {
        onSuccess: (saved) => onSaved(saved, true),
        onError: (error) => void applyFieldErrors(error, setError, ['title', 'description']),
      },
    );
  }

  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => void handleSubmit(onValid)(event)}
    >
      <p className={styles.lead}>
        Reviewers see the new wording from their next item on. Reviews already submitted keep their
        scores, so change how the criterion reads, not what it asks.
      </p>
      {formError !== null && (
        <Alert tone="error" role="alert">
          {formError}
        </Alert>
      )}
      <Field label="Title" hint="1 to 200 characters." error={errors.title?.message} required>
        {(control) => <TextInput {...control} autoComplete="off" {...register('title')} />}
      </Field>
      <Field
        label="Description"
        hint="Optional. What a reviewer should look at for this criterion."
        error={errors.description?.message}
      >
        {(control) => <TextArea {...control} rows={4} {...register('description')} />}
      </Field>
      <div className={styles.actions}>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" loading={update.isPending}>
          Save wording
        </Button>
      </div>
    </form>
  );
}
