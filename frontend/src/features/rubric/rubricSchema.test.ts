import { describe, expect, it } from 'vitest';

import type { Criterion } from '../../api/types';
import {
  emptyCriterion,
  formFieldFor,
  rubricSchema,
  toCriterionForm,
  toCriterionInput,
  type CriterionForm,
} from './rubricSchema';

const valid = (overrides: Partial<CriterionForm> = {}): CriterionForm => ({
  ...emptyCriterion(),
  key: 'accuracy',
  title: 'Accuracy',
  ...overrides,
});

function messages(criteria: CriterionForm[]): Record<string, string> {
  const result = rubricSchema.safeParse({ criteria });
  if (result.success) return {};
  return Object.fromEntries(result.error.issues.map((i) => [i.path.join('.'), i.message]));
}

describe('rubricSchema', () => {
  it('accepts a valid ordinal and a valid nominal criterion', () => {
    expect(
      messages([
        valid(),
        valid({ key: 'verdict', kind: 'nominal', labels: [{ text: 'Yes' }, { text: 'No' }] }),
      ]),
    ).toEqual({});
  });

  it.each(['A', 'a', '1abc', 'has space', 'Upper_case', `a${'b'.repeat(31)}`])(
    'rejects the key %j',
    (key) => {
      expect(messages([valid({ key })])).toHaveProperty('criteria.0.key');
    },
  );

  it('flags the second use of a key, naming the first', () => {
    expect(messages([valid(), valid({ title: 'Again' })])).toEqual({
      'criteria.1.key': 'Key “accuracy” is already used by criterion 1. Keys must be unique.',
    });
  });

  it('requires an ordinal scale of 2 to 10 whole-number points', () => {
    expect(messages([valid({ scale_min: 3, scale_max: 3 })])).toEqual({
      'criteria.0.scale_max': 'The highest value must be greater than the lowest value.',
    });
    expect(messages([valid({ scale_min: 0, scale_max: 10 })])).toEqual({
      'criteria.0.scale_max': 'A scale can have at most 10 points.',
    });
    expect(messages([valid({ scale_min: 0, scale_max: 9 })])).toEqual({});
    expect(messages([valid({ scale_min: NaN, scale_max: 2.5 })])).toEqual({
      'criteria.0.scale_min': 'Enter a whole number.',
      'criteria.0.scale_max': 'Enter a whole number.',
    });
  });

  it('requires at least two labelled categories for a nominal criterion', () => {
    expect(messages([valid({ kind: 'nominal', labels: [{ text: 'Only' }] })])).toEqual({
      'criteria.0.labels': 'Add at least 2 categories.',
    });
    expect(
      messages([valid({ kind: 'nominal', labels: [{ text: 'Yes' }, { text: '  ' }] })]),
    ).toEqual({ 'criteria.0.labels.1.text': 'Enter a label.' });
  });

  it('requires a positive weight', () => {
    expect(messages([valid({ weight: 0 })])).toHaveProperty('criteria.0.weight');
    expect(messages([valid({ weight: NaN })])).toHaveProperty('criteria.0.weight');
  });

  // The limits below are the API's (M1-D6: the form used to let them through, and the
  // refusal came back from the server in its own words).
  it('accepts a weight with two decimals and refuses a third', () => {
    expect(messages([valid({ weight: 1.25 })])).toEqual({});
    expect(messages([valid({ weight: 0.1 + 0.2 - 0.3 + 2.05 })])).toEqual({});
    expect(messages([valid({ weight: 1.255 })])).toEqual({
      'criteria.0.weight': 'Enter at most 2 decimals.',
    });
  });

  it('keeps scale values within what the database stores', () => {
    expect(messages([valid({ scale_min: 32760, scale_max: 32767 })])).toEqual({});
    expect(messages([valid({ scale_min: 32765, scale_max: 32770 })])).toEqual({
      'criteria.0.scale_max': 'Enter a value from -32768 to 32767.',
    });
    expect(messages([valid({ scale_min: -40000, scale_max: -39995 })])).toHaveProperty(
      'criteria.0.scale_min',
    );
  });

  it('allows 50 criteria and not 51', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => valid({ key: `criterion_${index}` }));
    expect(messages(many(50))).toEqual({});
    expect(messages(many(51))).toEqual({ criteria: 'A rubric can have at most 50 criteria.' });
  });
});

describe('conversion between the API and the form', () => {
  const stored: Criterion = {
    id: 7,
    position: 1,
    key: 'accuracy',
    title: 'Accuracy',
    description: 'Is it right?',
    kind: 'ordinal',
    scale_min: 1,
    scale_max: 3,
    labels: [
      { value: 1, label: 'Poor' },
      { value: 3, label: 'Great' },
    ],
    weight: 2,
    rationale_required: true,
  };

  it('round-trips an ordinal criterion with partial labels', () => {
    const form = toCriterionForm(stored);
    expect(form.labels).toEqual([{ text: 'Poor' }, { text: '' }, { text: 'Great' }]);

    expect({ ...toCriterionInput(form), id: stored.id, position: stored.position }).toEqual(stored);
  });

  it('drops ordinal labels outside a narrowed range', () => {
    const form = { ...toCriterionForm(stored), scale_max: 2 };
    expect(toCriterionInput(form).labels).toEqual([{ value: 1, label: 'Poor' }]);
  });

  it('derives a 0-based scale from the nominal categories', () => {
    const input = toCriterionInput(
      valid({ kind: 'nominal', labels: [{ text: ' Yes ' }, { text: 'No' }, { text: 'Unsure' }] }),
    );
    expect(input).toMatchObject({
      scale_min: 0,
      scale_max: 2,
      labels: [
        { value: 0, label: 'Yes' },
        { value: 1, label: 'No' },
        { value: 2, label: 'Unsure' },
      ],
    });
  });
});

describe('formFieldFor', () => {
  it.each([
    ['criteria.1.key', 'criteria.1.key'],
    ['2.scale_max', 'criteria.2.scale_max'],
    ['criteria.0.labels', 'criteria.0.labels'],
    ['criteria.0.labels.2.label', 'criteria.0.labels.2.text'],
  ])('maps %s to %s', (serverField, formField) => {
    expect(formFieldFor(serverField)).toBe(formField);
  });

  it('returns null for a field the form does not have', () => {
    expect(formFieldFor('criteria')).toBeNull();
    expect(formFieldFor('criteria.0.unknown')).toBeNull();
  });
});
