import { useRef } from 'react';
import { useFieldArray, useFormContext } from 'react-hook-form';

import { Button } from '../../components/Button';
import { ErrorIcon, Field } from '../../components/Field';
import { TextInput } from '../../components/inputs';
import styles from './scaleEditors.module.css';
import { MAX_SCALE_POINTS, MIN_CATEGORIES, type RubricForm } from './rubricSchema';

/** The categories of a nominal criterion. Their order defines the stored values 0, 1, 2… */
export function NominalCategoriesEditor({ index }: { index: number }) {
  const {
    register,
    control,
    setFocus,
    formState: { errors },
  } = useFormContext<RubricForm>();
  const { fields, append, remove } = useFieldArray({
    control,
    name: `criteria.${index}.labels`,
  });
  const addRef = useRef<HTMLButtonElement>(null);
  const labelErrors = errors.criteria?.[index]?.labels;
  const listError = labelErrors?.root?.message ?? labelErrors?.message;
  const canRemove = fields.length > MIN_CATEGORIES;
  const canAdd = fields.length < MAX_SCALE_POINTS;

  function removeCategory(position: number) {
    remove(position);
    // The removed input took focus with it: continue on its neighbour.
    const neighbour = Math.min(position, fields.length - 2);
    if (neighbour >= 0) setFocus(`criteria.${index}.labels.${neighbour}.text`);
    else addRef.current?.focus();
  }

  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>Categories</legend>
      <p className={styles.note}>
        {MIN_CATEGORIES} to {MAX_SCALE_POINTS} categories. Reviewers pick exactly one.
      </p>
      <ol className={styles.categories}>
        {fields.map((field, position) => (
          <li key={field.id} className={styles.category}>
            <Field
              label={`Category ${position + 1}`}
              error={labelErrors?.[position]?.text?.message}
              required
            >
              {(props) => (
                <TextInput
                  {...props}
                  autoComplete="off"
                  {...register(`criteria.${index}.labels.${position}.text`)}
                />
              )}
            </Field>
            <Button
              size="sm"
              variant="ghost"
              data-action="remove-category"
              aria-label={`Remove category ${position + 1}`}
              disabled={!canRemove}
              onClick={() => removeCategory(position)}
            >
              Remove
            </Button>
          </li>
        ))}
      </ol>
      {listError !== undefined && (
        <p className={styles.error} role="alert">
          <ErrorIcon />
          {listError}
        </p>
      )}
      <div>
        <Button
          ref={addRef}
          size="sm"
          disabled={!canAdd}
          onClick={() =>
            append({ text: '' }, { focusName: `criteria.${index}.labels.${fields.length}.text` })
          }
        >
          Add category
        </Button>
      </div>
    </fieldset>
  );
}
