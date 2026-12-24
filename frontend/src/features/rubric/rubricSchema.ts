import { z } from 'zod';

import type { Criterion, CriterionInput } from '../../api/types';
import { hasAtMostDecimals } from '../projects/projectSchema';

/** The most scale points a criterion can have: `scale_max - scale_min <= 9`. */
export const MAX_SCALE_POINTS = 10;
export const MIN_CATEGORIES = 2;
/** The most criteria a rubric can have (the API refuses a longer list). */
export const MAX_CRITERIA = 50;
/** Scale values are stored as 16-bit integers. */
const SMALLINT_MIN = -32768;
const SMALLINT_MAX = 32767;

const KEY_PATTERN = /^[a-z][a-z0-9_]{1,30}$/;

/**
 * One criterion as the form holds it.
 *
 * `labels` is positional: for a nominal criterion entry `i` is the label of value `i`; for an
 * ordinal one it is the optional label of `scale_min + i`. The scale bounds may be `NaN` while
 * a number field is empty, and are ignored for nominal criteria (their scale follows from the
 * number of categories).
 */
const criterionSchema = z
  .object({
    key: z
      .string()
      .regex(
        KEY_PATTERN,
        'Use 2 to 31 characters: a lowercase letter first, then lowercase letters, digits or underscores.',
      ),
    title: z.string().trim().min(1, 'Enter a title.').max(200, 'Enter at most 200 characters.'),
    description: z.string().max(2000, 'Enter at most 2000 characters.'),
    kind: z.enum(['ordinal', 'nominal']),
    scale_min: z.number().or(z.nan()),
    scale_max: z.number().or(z.nan()),
    labels: z.array(z.object({ text: z.string().max(80, 'Enter at most 80 characters.') })),
    weight: z
      .number({ invalid_type_error: 'Enter a weight greater than 0.' })
      .gt(0, 'Enter a weight greater than 0.')
      .max(999.99, 'Enter a weight of at most 999.99.')
      .refine((value) => hasAtMostDecimals(value, 2), 'Enter at most 2 decimals.'),
    rationale_required: z.boolean(),
  })
  .superRefine((criterion, context) => {
    const issue = (path: (string | number)[], message: string) =>
      context.addIssue({ code: z.ZodIssueCode.custom, path, message });

    if (criterion.kind === 'ordinal') {
      const { scale_min: min, scale_max: max } = criterion;
      if (!Number.isInteger(min)) issue(['scale_min'], 'Enter a whole number.');
      if (!Number.isInteger(max)) issue(['scale_max'], 'Enter a whole number.');
      if (!Number.isInteger(min) || !Number.isInteger(max)) return;
      const inRange = (value: number) => value >= SMALLINT_MIN && value <= SMALLINT_MAX;
      if (!inRange(min)) {
        issue(['scale_min'], `Enter a value from ${SMALLINT_MIN} to ${SMALLINT_MAX}.`);
      }
      if (!inRange(max)) {
        issue(['scale_max'], `Enter a value from ${SMALLINT_MIN} to ${SMALLINT_MAX}.`);
      }
      if (!inRange(min) || !inRange(max)) return;
      if (max <= min) {
        issue(['scale_max'], 'The highest value must be greater than the lowest value.');
      } else if (max - min + 1 > MAX_SCALE_POINTS) {
        issue(['scale_max'], `A scale can have at most ${MAX_SCALE_POINTS} points.`);
      }
      return;
    }

    if (criterion.labels.length < MIN_CATEGORIES) {
      issue(['labels'], `Add at least ${MIN_CATEGORIES} categories.`);
    } else if (criterion.labels.length > MAX_SCALE_POINTS) {
      issue(['labels'], `A criterion can have at most ${MAX_SCALE_POINTS} categories.`);
    }
    criterion.labels.forEach((label, index) => {
      if (label.text.trim() === '') issue(['labels', index, 'text'], 'Enter a label.');
    });
  });

export const rubricSchema = z
  .object({
    criteria: z
      .array(criterionSchema)
      .max(MAX_CRITERIA, `A rubric can have at most ${MAX_CRITERIA} criteria.`),
  })
  .superRefine((rubric, context) => {
    rubric.criteria.forEach((criterion, index) => {
      if (criterion.key === '') return;
      const first = rubric.criteria.findIndex((other) => other.key === criterion.key);
      if (first !== index) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['criteria', index, 'key'],
          message: `Key “${criterion.key}” is already used by criterion ${first + 1}. Keys must be unique.`,
        });
      }
    });
  });

export type RubricForm = z.infer<typeof rubricSchema>;
export type CriterionForm = RubricForm['criteria'][number];

export function emptyCriterion(): CriterionForm {
  return {
    key: '',
    title: '',
    description: '',
    kind: 'ordinal',
    scale_min: 1,
    scale_max: 5,
    labels: [],
    weight: 1,
    rationale_required: false,
  };
}

export function toCriterionForm(criterion: Criterion): CriterionForm {
  const points = criterion.scale_max - criterion.scale_min + 1;
  return {
    key: criterion.key,
    title: criterion.title,
    description: criterion.description,
    kind: criterion.kind,
    scale_min: criterion.scale_min,
    scale_max: criterion.scale_max,
    labels: Array.from({ length: points }, (_, index) => ({
      text:
        criterion.labels.find((label) => label.value === criterion.scale_min + index)?.label ?? '',
    })),
    weight: criterion.weight,
    rationale_required: criterion.rationale_required,
  };
}

/** Convert a validated form entry to the API shape. */
export function toCriterionInput(form: CriterionForm): CriterionInput {
  const common = {
    key: form.key,
    title: form.title,
    description: form.description.trim(),
    weight: form.weight,
    rationale_required: form.rationale_required,
  };

  if (form.kind === 'nominal') {
    return {
      ...common,
      kind: 'nominal',
      scale_min: 0,
      scale_max: form.labels.length - 1,
      labels: form.labels.map((label, value) => ({ value, label: label.text.trim() })),
    };
  }

  const points = form.scale_max - form.scale_min + 1;
  return {
    ...common,
    kind: 'ordinal',
    scale_min: form.scale_min,
    scale_max: form.scale_max,
    // Labels typed for points that a later, narrower range no longer has are dropped.
    labels: form.labels
      .slice(0, points)
      .map((label, index) => ({ value: form.scale_min + index, label: label.text.trim() }))
      .filter((label) => label.label !== ''),
  };
}

const SERVER_FIELD =
  /^(?:criteria\.)?(\d+)\.(key|title|description|kind|scale_min|scale_max|weight|labels)(?:\.(\d+))?/;

/**
 * Map the `field` of an API validation detail (for example `criteria.1.key` or
 * `criteria.0.labels.2.label`) to the form field that should show it.
 */
export function formFieldFor(serverField: string): string | null {
  const match = SERVER_FIELD.exec(serverField);
  if (!match) return null;
  const [, index, field, labelIndex] = match;
  if (field === 'labels') {
    return labelIndex === undefined
      ? `criteria.${index}.labels`
      : `criteria.${index}.labels.${labelIndex}.text`;
  }
  return `criteria.${index}.${field}`;
}
