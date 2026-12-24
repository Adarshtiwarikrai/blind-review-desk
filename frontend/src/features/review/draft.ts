import type { DraftInput, SubmitInput } from '../../api/hooks/assignments';
import type { ApiErrorDetail, Assignment, Criterion, DraftScore } from '../../api/types';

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

// --- Submitting --------------------------------------------------------------------------------

/** Limits of docs/SPEC.md section 3.5.2, checked here before the API checks them again. */
export const MAX_RATIONALE = 2000;
export const MAX_COMMENT = 4000;

/**
 * Messages by field. The names are the ones the API uses in the `details` of a 422, so a
 * message from the client and one from the server land on the same control.
 */
export type FieldErrors = Record<string, string>;

export const COMMENT_FIELD = 'comment';
export const valueField = (criterion: Criterion) => `scores.${criterion.id}.value`;
export const rationaleField = (criterion: Criterion) => `scores.${criterion.id}.rationale`;

/** Every field of the form, top to bottom: the first one with a message gets focus. */
export function fieldOrder(criteria: Criterion[]): string[] {
  return [
    ...criteria.flatMap((criterion) => [valueField(criterion), rationaleField(criterion)]),
    COMMENT_FIELD,
  ];
}

/** What stops this draft from being submitted; empty when nothing does. */
export function validateDraft(draft: ReviewDraft, criteria: Criterion[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const criterion of criteria) {
    const { value, rationale } = scoreOf(draft, criterion);
    if (value === null) errors[valueField(criterion)] = 'Choose a value.';
    if (rationale.trim().length > MAX_RATIONALE) {
      errors[rationaleField(criterion)] =
        `Enter at most ${MAX_RATIONALE} characters (now ${rationale.trim().length}).`;
    } else if (criterion.rationale_required && rationale.trim() === '') {
      errors[rationaleField(criterion)] = 'This criterion needs a rationale.';
    }
  }
  if (draft.comment.trim().length > MAX_COMMENT) {
    errors[COMMENT_FIELD] =
      `Enter at most ${MAX_COMMENT} characters (now ${draft.comment.trim().length}).`;
  }
  return errors;
}

/** The body of a submit: a value for every criterion, text without the surrounding blanks. */
export function toSubmitInput(draft: ReviewDraft, criteria: Criterion[]): SubmitInput {
  const scores: SubmitInput['scores'] = {};
  for (const criterion of criteria) {
    const { value, rationale } = scoreOf(draft, criterion);
    if (value === null) throw new Error(`Criterion ${criterion.id} has no value`);
    scores[String(criterion.id)] = { value, rationale: rationale.trim() };
  }
  return { scores, comment: draft.comment.trim() };
}

/**
 * The `details` of a 422, sorted onto the fields of the form. A detail about a whole score
 * (`scores.<id>`) goes to its value. Anything the form has no field for comes back in `other`,
 * to be shown above the buttons: a message must never be dropped.
 */
export function serverFieldErrors(
  details: ApiErrorDetail[],
  criteria: Criterion[],
): { fields: FieldErrors; other: string[] } {
  const known = new Set(fieldOrder(criteria));
  const fields: FieldErrors = {};
  const other: string[] = [];
  for (const { field, issue } of details) {
    const name = known.has(`${field}.value`) ? `${field}.value` : field;
    if (!known.has(name)) other.push(field === '' ? issue : `${field}: ${issue}`);
    else fields[name] = name in fields ? `${fields[name]} ${issue}` : issue;
  }
  return { fields, other };
}
