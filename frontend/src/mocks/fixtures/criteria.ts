import type { Criterion } from '../../api/types';
import { ACTIVE_PROJECT_ID } from './projects';

export interface MockCriterion extends Criterion {
  project_id: number;
}

function ordinal(id: number, position: number, key: string, title: string, description: string) {
  return {
    id,
    project_id: ACTIVE_PROJECT_ID,
    position,
    key,
    title,
    description,
    kind: 'ordinal',
    scale_min: 1,
    scale_max: 5,
    labels: [
      { value: 1, label: 'Poor' },
      { value: 5, label: 'Excellent' },
    ],
    weight: 1,
    rationale_required: false,
  } satisfies MockCriterion;
}

/** The active project's frozen rubric: three ordinal criteria (1 to 5) and one nominal. */
export function seedCriteria(): MockCriterion[] {
  return [
    ordinal(1, 1, 'accuracy', 'Accuracy', 'Does the summary state only what the article says?'),
    ordinal(2, 2, 'coverage', 'Coverage', 'Does it include the main points?'),
    ordinal(3, 3, 'fluency', 'Fluency', 'Is it easy to read?'),
    {
      id: 4,
      project_id: ACTIVE_PROJECT_ID,
      position: 4,
      key: 'verdict',
      title: 'Overall verdict',
      description: 'Would you publish this summary?',
      kind: 'nominal',
      scale_min: 0,
      scale_max: 2,
      labels: [
        { value: 0, label: 'Publish as is' },
        { value: 1, label: 'Needs edits' },
        { value: 2, label: 'Reject' },
      ],
      weight: 2,
      rationale_required: true,
    },
  ];
}
