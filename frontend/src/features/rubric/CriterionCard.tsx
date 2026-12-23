import { useId } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';

import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Checkbox, Select, TextArea, TextInput } from '../../components/inputs';
import styles from './CriterionCard.module.css';
import { NominalCategoriesEditor } from './NominalCategoriesEditor';
import { OrdinalScaleEditor } from './OrdinalScaleEditor';
import type { RubricForm } from './rubricSchema';

interface CriterionCardProps {
  index: number;
  /** Number of criteria in the rubric. */
  count: number;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
}

/** One criterion of the rubric editor: its fields plus the move and remove controls. */
export function CriterionCard({ index, count, onMove, onRemove }: CriterionCardProps) {
  const headingId = useId();
  const {
    register,
    setValue,
    control,
    formState: { errors },
  } = useFormContext<RubricForm>();
  const title = useWatch({ control, name: `criteria.${index}.title` });
  const kind = useWatch({ control, name: `criteria.${index}.kind` });
  const fieldErrors = errors.criteria?.[index];
  const label = title.trim() === '' ? `Criterion ${index + 1}` : title.trim();
  const isFirst = index === 0;
  const isLast = index === count - 1;

  /** The two kinds read `labels` and the scale differently, so each starts from a clean slate. */
  function onKindChange(next: string) {
    if (next === 'nominal') {
      setValue(`criteria.${index}.labels`, [{ text: '' }, { text: '' }]);
    } else {
      setValue(`criteria.${index}.labels`, []);
      setValue(`criteria.${index}.scale_min`, 1);
      setValue(`criteria.${index}.scale_max`, 5);
    }
  }

  return (
    <section className={styles.card} aria-labelledby={headingId} data-criterion-index={index}>
      <div className={styles.header}>
        <h3 className={styles.heading} id={headingId}>
          <span className={styles.number}>Criterion {index + 1}</span>{' '}
          {title.trim() !== '' && <span className={styles.name}>{title.trim()}</span>}
        </h3>
        <div className={styles.tools}>
          {/* aria-disabled instead of disabled: the button must keep focus when the criterion
              reaches the top or the bottom after repeated presses. */}
          <Button
            size="sm"
            data-action="move-up"
            aria-label={`Move ${label} up`}
            aria-disabled={isFirst || undefined}
            onClick={() => onMove(index, index - 1)}
          >
            <ArrowIcon direction="up" /> Up
          </Button>
          <Button
            size="sm"
            data-action="move-down"
            aria-label={`Move ${label} down`}
            aria-disabled={isLast || undefined}
            onClick={() => onMove(index, index + 1)}
          >
            <ArrowIcon direction="down" /> Down
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-action="remove"
            aria-label={`Remove ${label}`}
            onClick={() => onRemove(index)}
          >
            Remove
          </Button>
        </div>
      </div>

      <div className={styles.grid}>
        <Field label="Title" error={fieldErrors?.title?.message} required>
          {(props) => (
            <TextInput {...props} autoComplete="off" {...register(`criteria.${index}.title`)} />
          )}
        </Field>
        <Field
          label="Key"
          hint="Identifies the criterion in exports, for example accuracy."
          error={fieldErrors?.key?.message}
          required
        >
          {(props) => (
            <TextInput
              {...props}
              className={styles.mono}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              {...register(`criteria.${index}.key`)}
            />
          )}
        </Field>
      </div>

      <Field
        label="Description"
        hint="Optional. Tell reviewers what to look for."
        error={fieldErrors?.description?.message}
      >
        {(props) => <TextArea {...props} rows={2} {...register(`criteria.${index}.description`)} />}
      </Field>

      <div className={styles.grid}>
        <Field
          label="Scale type"
          hint="Ordinal values have an order; nominal ones are categories."
          error={fieldErrors?.kind?.message}
          required
        >
          {(props) => (
            <Select
              {...props}
              {...register(`criteria.${index}.kind`, {
                onChange: (event: { target: { value: string } }) =>
                  onKindChange(event.target.value),
              })}
            >
              <option value="ordinal">Ordinal (ordered scale)</option>
              <option value="nominal">Nominal (categories)</option>
            </Select>
          )}
        </Field>
        <Field
          label="Weight"
          hint="Share of this criterion in the disagreement score."
          error={fieldErrors?.weight?.message}
          required
        >
          {(props) => (
            <TextInput
              {...props}
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              {...register(`criteria.${index}.weight`, { valueAsNumber: true })}
            />
          )}
        </Field>
      </div>

      {kind === 'nominal' ? (
        <NominalCategoriesEditor index={index} />
      ) : (
        <OrdinalScaleEditor index={index} />
      )}

      <Checkbox
        label="Reviewers must write a rationale for this criterion"
        {...register(`criteria.${index}.rationale_required`)}
      />
    </section>
  );
}

function ArrowIcon({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg className={styles.icon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d={direction === 'up' ? 'M8 13V3m0 0L4 7m4-4l4 4' : 'M8 3v10m0 0l-4-4m4 4l4-4'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
