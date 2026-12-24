import type { DraftInput } from '../../api/hooks/assignments';
import type { Assignment, Criterion, DraftScore } from '../../api/types';

/** What the reviewer has entered for one item: a score per criterion and an overall comment. */
export interface ReviewDraft {
  scores: Record<string, DraftScore>;
  comment: string;
}

export interface ScaleOption {
  value: number;
  /** The owner's caption for this value, when there is one. */
  label: string | null;
  /** The digit that chooses this option: 1 to 9 for the first nine, 0 for the tenth. */
  shortcut: string;
}

/** Every value of a criterion's scale, lowest first (at most ten, by the rubric's limits). */
export function scaleOptions(criterion: Criterion): ScaleOption[] {
  const options: ScaleOption[] = [];
  for (let value = criterion.scale_min; value <= criterion.scale_max; value += 1) {
    const position = options.length + 1;
    options.push({
      value,
      label: criterion.labels.find((label) => label.value === value)?.label ?? null,
      shortcut: String(position % 10),
    });
  }
  return options;
}

/** How a chosen value reads: "4", "5 Excellent", or just the caption of a nominal category. */
export function optionText(criterion: Criterion, option: ScaleOption): string {
  if (criterion.kind === 'nominal') return option.label ?? String(option.value);
  return option.label === null ? String(option.value) : `${option.value} ${option.label}`;
}

export function inOrder(criteria: Criterion[]): Criterion[] {
  return [...criteria].sort((a, b) => a.position - b.position);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onScale(value: unknown, criterion: Criterion): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= criterion.scale_min &&
    value <= criterion.scale_max
  );
}

/**
 * A complete draft (an entry for every criterion) from whatever was stored. Deliberately
 * tolerant: a draft nobody has saved yet may be `{}`, a partial save leaves criteria out, and a
 * copy kept in this browser may predate a change of the rubric's wording.
 */
export function completeDraft(stored: unknown, criteria: Criterion[]): ReviewDraft {
  const source = isRecord(stored) ? stored : {};
  const storedScores = isRecord(source.scores) ? source.scores : {};
  const scores: Record<string, DraftScore> = {};
  for (const criterion of criteria) {
    const entry = storedScores[String(criterion.id)];
    const score = isRecord(entry) ? entry : {};
    scores[String(criterion.id)] = {
      value: onScale(score.value, criterion) ? score.value : null,
      rationale: typeof score.rationale === 'string' ? score.rationale : '',
    };
  }
  return { scores, comment: typeof source.comment === 'string' ? source.comment : '' };
}

/** The draft the API holds for an assignment, completed for its rubric. */
export function serverDraft(assignment: Assignment): ReviewDraft {
  return completeDraft(assignment.draft, assignment.criteria);
}

export function scoreOf(draft: ReviewDraft, criterion: Criterion): DraftScore {
  return draft.scores[String(criterion.id)] ?? { value: null, rationale: '' };
}

export function withScore(
  draft: ReviewDraft,
  criterion: Criterion,
  change: Partial<DraftScore>,
): ReviewDraft {
  return {
    ...draft,
    scores: {
      ...draft.scores,
      [String(criterion.id)]: { ...scoreOf(draft, criterion), ...change },
    },
  };
}

export function scoredCount(draft: ReviewDraft, criteria: Criterion[]): number {
  return criteria.filter((criterion) => scoreOf(draft, criterion).value !== null).length;
}

/** Whether the reviewer has entered anything at all. */
export function isEmptyDraft(draft: ReviewDraft): boolean {
  return (
    draft.comment.trim() === '' &&
    Object.values(draft.scores).every(
      (score) => score.value === null && score.rationale.trim() === '',
    )
  );
}

/** The body of a draft save: everything, exactly as typed. */
export function toDraftInput(draft: ReviewDraft): DraftInput {
  return { scores: draft.scores, comment: draft.comment };
}
