import { useFormContext, useWatch } from 'react-hook-form';

import { Field } from '../../components/Field';
import { TextInput } from '../../components/inputs';
import styles from './scaleEditors.module.css';
import { MAX_SCALE_POINTS, type RubricForm } from './rubricSchema';

/** Bounds of an ordinal scale, plus an optional label for each of its points. */
export function OrdinalScaleEditor({ index }: { index: number }) {
  const {
    register,
    control,
    formState: { errors },
  } = useFormContext<RubricForm>();
  const min = useWatch({ control, name: `criteria.${index}.scale_min` });
  const max = useWatch({ control, name: `criteria.${index}.scale_max` });
  const fieldErrors = errors.criteria?.[index];

  const points = max - min + 1;
  const validRange =
    Number.isInteger(min) && Number.isInteger(max) && points >= 2 && points <= MAX_SCALE_POINTS;

  return (
    <fieldset className={styles.group}>
      <legend className={styles.legend}>Scale</legend>
      <div className={styles.bounds}>
        <Field label="Lowest value" error={fieldErrors?.scale_min?.message} required>
          {(props) => (
            <TextInput
              {...props}
              type="number"
              inputMode="numeric"
              step={1}
              {...register(`criteria.${index}.scale_min`, { valueAsNumber: true })}
            />
          )}
        </Field>
        <Field
          label="Highest value"
          hint={`At most ${MAX_SCALE_POINTS} points in total.`}
          error={fieldErrors?.scale_max?.message}
          required
        >
          {(props) => (
            <TextInput
              {...props}
              type="number"
              inputMode="numeric"
              step={1}
              {...register(`criteria.${index}.scale_max`, { valueAsNumber: true })}
            />
          )}
        </Field>
      </div>
      {validRange && (
        <fieldset className={styles.labels}>
          <legend className={styles.sublegend}>
            Labels <span className={styles.optional}>(optional, shown beside each value)</span>
          </legend>
          <div className={styles.labelGrid}>
            {Array.from({ length: points }, (_, offset) => (
              <Field
                key={offset}
                label={`Label for ${min + offset}`}
                error={fieldErrors?.labels?.[offset]?.text?.message}
              >
                {(props) => (
                  <TextInput
                    {...props}
                    autoComplete="off"
                    {...register(`criteria.${index}.labels.${offset}.text`)}
                  />
                )}
              </Field>
            ))}
          </div>
        </fieldset>
      )}
    </fieldset>
  );
}
