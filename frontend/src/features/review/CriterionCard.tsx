import { useId } from 'react';

import type { Criterion, DraftScore } from '../../api/types';
import { cx } from '../../components/cx';
import { ErrorIcon, Field } from '../../components/Field';
import { TextArea } from '../../components/inputs';
import styles from './CriterionCard.module.css';
import { optionText, scaleOptions } from './draft';

interface CriterionCardProps {
  criterion: Criterion;
  /** 0-based place in the rubric; `data-criterion-index` lets the workspace find the card. */
  index: number;
  score: DraftScore;
  /** The criterion the number keys act on. */
  active: boolean;
  valueError?: string;
  rationaleError?: string;
  onValue: (value: number) => void;
  onRationale: (rationale: string) => void;
  /** Focus entered the card, by Tab or pointer. */
  onActivate: () => void;
}

/**
 * One criterion of the rubric: its scale as a radio group and a rationale. The group is named
 * by the criterion's title and described by its description and, when there is one, its error.
 */
export function CriterionCard({
  criterion,
  index,
  score,
  active,
  valueError,
  rationaleError,
  onValue,
  onRationale,
  onActivate,
}: CriterionCardProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const descriptionId = `${id}-description`;
  const errorId = `${id}-error`;
  const describedBy = cx(
    criterion.description !== '' && descriptionId,
    valueError !== undefined && errorId,
  );

  return (
    <li
      className={cx(styles.card, active && styles.active)}
      data-criterion-index={index}
      data-active={active || undefined}
      onFocusCapture={onActivate}
    >
      <h4 className={styles.title} id={titleId}>
        <span className={styles.number} aria-hidden="true">
          {index + 1}.{' '}
        </span>
        {criterion.title}
      </h4>
      {criterion.description !== '' && (
        <p className={styles.description} id={descriptionId}>
          {criterion.description}
        </p>
      )}
      <div
        className={styles.options}
        role="radiogroup"
        aria-labelledby={titleId}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        aria-required="true"
        aria-invalid={valueError !== undefined ? true : undefined}
      >
        {scaleOptions(criterion).map((option) => (
          <label key={option.value} className={styles.option}>
            <input
              type="radio"
              name={`criterion-${criterion.id}`}
              value={option.value}
              checked={score.value === option.value}
              onChange={() => onValue(option.value)}
            />
            <kbd className={styles.key} aria-hidden="true">
              {option.shortcut}
            </kbd>
            <span>{optionText(criterion, option)}</span>
          </label>
        ))}
      </div>
      {valueError !== undefined && (
        <p className={styles.error} id={errorId}>
          <ErrorIcon />
          {valueError}
        </p>
      )}
      <Field
        label={
          <>
            Rationale<span className="visually-hidden"> for {criterion.title}</span>
          </>
        }
        hint={criterion.rationale_required ? 'Say why you chose this value.' : undefined}
        required={criterion.rationale_required}
        error={rationaleError}
      >
        {(control) => (
          <TextArea
            {...control}
            rows={2}
            value={score.rationale}
            onChange={(event) => onRationale(event.target.value)}
          />
        )}
      </Field>
    </li>
  );
}
