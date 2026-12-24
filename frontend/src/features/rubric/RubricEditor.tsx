import { zodResolver } from '@hookform/resolvers/zod';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FormProvider, useFieldArray, useForm, type FieldPath } from 'react-hook-form';

import { isApiError } from '../../api/errors';
import { useReplaceCriteria } from '../../api/hooks/criteria';
import type { Criterion } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { EmptyState } from '../../components/EmptyState';
import { errorMessage } from '../../components/ErrorState';
import { useToast } from '../../components/Toast';
import { CriterionCard } from './CriterionCard';
import { PublishRubric } from './PublishRubric';
import styles from './RubricEditor.module.css';
import {
  emptyCriterion,
  formFieldFor,
  MAX_CRITERIA,
  type RubricForm,
  rubricSchema,
  toCriterionForm,
  toCriterionInput,
} from './rubricSchema';

interface RubricEditorProps {
  projectId: number;
  projectName: string;
  /** The saved rubric the editor starts from. */
  criteria: Criterion[];
}

/** Where to put focus once the list has re-rendered after an add, a move or a removal. */
interface PendingFocus {
  /** Index of the criterion card, or -1 for the "Add criterion" button. */
  index: number;
  /** Selector of the control inside that card. */
  selector: string;
}

const toForm = (criteria: Criterion[]): RubricForm => ({ criteria: criteria.map(toCriterionForm) });

/**
 * Editor for the rubric of a draft project. Criteria are added, removed and reordered locally
 * (buttons, or Alt+ArrowUp / Alt+ArrowDown from anywhere inside a criterion) and the whole
 * ordered list is saved in one request, as the API replaces the rubric atomically.
 */
export function RubricEditor({ projectId, projectName, criteria }: RubricEditorProps) {
  const replace = useReplaceCriteria(projectId);
  const showToast = useToast();
  const form = useForm<RubricForm>({
    resolver: zodResolver(rubricSchema),
    defaultValues: toForm(criteria),
  });
  const { control, handleSubmit, getValues, setError, reset, formState } = form;
  const { fields, append, remove, move } = useFieldArray({ control, name: 'criteria' });

  const listRef = useRef<HTMLOListElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<PendingFocus | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [unmappedIssues, setUnmappedIssues] = useState<string[]>([]);

  // Keyed on the rows, not on every render: the target only exists once React has committed
  // the new rows, and an earlier render (the form turning clean after a save, say) would
  // otherwise spend the request on an input that is about to be replaced.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    const target =
      pending.index < 0
        ? addRef.current
        : listRef.current?.querySelector<HTMLElement>(
            `[data-criterion-index="${pending.index}"] ${pending.selector}`,
          );
    target?.focus();
  }, [fields]);

  const nameOf = useCallback(
    (index: number) => getValues(`criteria.${index}.title`).trim() || `Criterion ${index + 1}`,
    [getValues],
  );

  const moveCriterion = useCallback(
    (from: number, to: number) => {
      if (to < 0 || to >= fields.length) return;
      // Keep focus on the control the user is on; it travels with its criterion.
      const active = document.activeElement;
      let selector = `[data-action="${to < from ? 'move-up' : 'move-down'}"]`;
      if (active instanceof HTMLElement) {
        const name = active.getAttribute('name');
        const prefix = `criteria.${from}.`;
        if (name?.startsWith(prefix)) {
          selector = `[name="criteria.${to}.${name.slice(prefix.length)}"]`;
        } else if (active.dataset.action !== undefined) {
          selector = `[data-action="${active.dataset.action}"]`;
        }
      }
      const name = nameOf(from);
      move(from, to);
      pendingFocus.current = { index: to, selector };
      setAnnouncement(`${name} moved to position ${to + 1} of ${fields.length}.`);
    },
    [fields.length, move, nameOf],
  );

  // Alt+ArrowUp / Alt+ArrowDown from any control inside a criterion moves that criterion.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      if (!(event.target instanceof Element)) return;
      const card = event.target.closest<HTMLElement>('[data-criterion-index]');
      if (!card) return;
      event.preventDefault();
      const from = Number(card.dataset.criterionIndex);
      moveCriterion(from, event.key === 'ArrowUp' ? from - 1 : from + 1);
    }
    list.addEventListener('keydown', onKeyDown);
    return () => list.removeEventListener('keydown', onKeyDown);
  }, [moveCriterion]);

  function addCriterion() {
    const index = fields.length;
    append(emptyCriterion(), { focusName: `criteria.${index}.title` });
    setAnnouncement(`Criterion ${index + 1} added.`);
  }

  function removeCriterion(index: number) {
    const name = nameOf(index);
    const remaining = fields.length - 1;
    remove(index);
    pendingFocus.current =
      remaining === 0
        ? { index: -1, selector: '' }
        : { index: Math.min(index, remaining - 1), selector: '[data-action="remove"]' };
    setAnnouncement(
      `${name} removed. ${remaining} ${remaining === 1 ? 'criterion remains' : 'criteria remain'}.`,
    );
  }

  /** Put the API's validation details on their fields; returns the ones that have no field. */
  function applyServerErrors(error: unknown): string[] {
    if (!isApiError(error)) return [];
    const unmapped: string[] = [];
    let focused = false;
    for (const detail of error.details) {
      const field = formFieldFor(detail.field);
      if (field === null) {
        unmapped.push(`${detail.field}: ${detail.issue}`);
        continue;
      }
      setError(
        field as FieldPath<RubricForm>,
        { type: 'server', message: detail.issue },
        { shouldFocus: !focused },
      );
      focused = true;
    }
    return unmapped;
  }

  function onValid(values: RubricForm) {
    setUnmappedIssues([]);
    replace.mutate(values.criteria.map(toCriterionInput), {
      onSuccess: (saved) => {
        // reset() gives every row a new id, so React re-creates the inputs and the browser drops
        // focus to the page. Put it back on the control the user saved from.
        const active = document.activeElement;
        const card = active?.closest<HTMLElement>('[data-criterion-index]');
        const name = active?.getAttribute('name');
        if (card && name) {
          pendingFocus.current = {
            index: Number(card.dataset.criterionIndex),
            selector: `[name="${name}"]`,
          };
        }
        reset(toForm(saved));
        showToast({ tone: 'success', message: 'Rubric saved.' });
      },
      onError: (error) => setUnmappedIssues(applyServerErrors(error)),
    });
  }

  const hasFieldErrors = formState.errors.criteria !== undefined;
  const requestFailed = replace.isError && !hasFieldErrors;

  return (
    <FormProvider {...form}>
      <form
        className={styles.form}
        noValidate
        aria-label="Rubric"
        onSubmit={(event) => void handleSubmit(onValid)(event)}
      >
        <p className={styles.help}>
          Reorder a criterion with its Move buttons, or press <kbd>Alt</kbd>+<kbd>↑</kbd> /{' '}
          <kbd>Alt</kbd>+<kbd>↓</kbd> while focus is inside it. Nothing is saved until you choose
          Save rubric.
        </p>

        {fields.length === 0 && (
          <EmptyState
            title="No criteria yet"
            description="Add the first criterion reviewers should score."
          />
        )}
        <ol className={styles.list} ref={listRef} aria-label="Criteria">
          {fields.map((field, index) => (
            <li key={field.id}>
              <CriterionCard
                index={index}
                count={fields.length}
                onMove={moveCriterion}
                onRemove={removeCriterion}
              />
            </li>
          ))}
        </ol>

        <p className="visually-hidden" role="status">
          {announcement}
        </p>

        {hasFieldErrors && formState.submitCount > 0 && (
          <Alert tone="error" role="alert">
            The rubric was not saved. Correct the fields marked with an error and save again.
          </Alert>
        )}
        {requestFailed && (
          <Alert tone="error" role="alert">
            {errorMessage(replace.error)}
            {unmappedIssues.length > 0 && (
              <ul>
                {unmappedIssues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}

        <div className={styles.actions}>
          <Button ref={addRef} disabled={fields.length >= MAX_CRITERIA} onClick={addCriterion}>
            Add criterion
          </Button>
          {fields.length >= MAX_CRITERIA && (
            <span className={styles.unsaved}>
              A rubric can have at most {MAX_CRITERIA} criteria.
            </span>
          )}
          <div className={styles.save}>
            {formState.isDirty && <span className={styles.unsaved}>Unsaved changes</span>}
            <Button type="submit" variant="primary" loading={replace.isPending}>
              Save rubric
            </Button>
          </div>
        </div>
      </form>
      <PublishRubric
        projectId={projectId}
        projectName={projectName}
        savedCount={criteria.length}
        hasUnsavedChanges={formState.isDirty}
      />
    </FormProvider>
  );
}
