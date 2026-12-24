/**
 * The API contract shared by both tracks: docs/SPEC.md sections 3.4, 3.4.1 and 3.4.2, verbatim.
 *
 * Mock handlers, fixtures, hooks and components all import from here, so a change to a shape is a
 * contract change and goes through the principal.
 */

// --- Conventions -------------------------------------------------------------------------------

export interface ApiErrorDetail {
  field: string;
  issue: string;
}

/** Body of every non-2xx response. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details: ApiErrorDetail[];
    /** Present on 500 `internal_error` only. */
    request_id?: string;
  };
}

/** Keyset-paginated list. There is no offset and no total count. */
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

/** A complete list that is not paginated (members, criteria): every row, no cursor. */
export interface ItemList<T> {
  items: T[];
}

export interface Health {
  status: 'ok';
}

// --- Resources ---------------------------------------------------------------------------------

export type Role = 'owner' | 'reviewer' | 'adjudicator';

export interface User {
  id: number;
  email: string;
  display_name: string;
  is_admin: boolean;
}

export interface Membership {
  project_id: number;
  role: Role;
}

/** Answer of `GET /auth/me`: the current user and the projects they belong to. */
export interface Me extends User {
  memberships: Membership[];
}

/** A project member: the membership joined with the user it belongs to. */
export interface Member {
  user_id: number;
  email: string;
  display_name: string;
  role: Role;
  added_at: string;
}

export interface Project {
  id: number;
  name: string;
  description: string;
  status: 'draft' | 'active' | 'archived';
  reviews_per_item: number;
  lease_minutes: number;
  adjudication_threshold: number;
  blind_model_labels: boolean;
  my_role: Role | null;
  item_counts: { open: number; needs_adjudication: number; resolved: number };
  created_at: string;
}

export interface Criterion {
  id: number;
  position: number;
  key: string;
  title: string;
  description: string;
  kind: 'ordinal' | 'nominal';
  scale_min: number;
  scale_max: number;
  labels: { value: number; label: string }[];
  weight: number;
  rationale_required: boolean;
}

/** A criterion as sent to the API: its place in the list is its position, and ids are assigned. */
export type CriterionInput = Omit<Criterion, 'id' | 'position'>;

export interface ImportLineError {
  /** Physical 1-based line number in the uploaded file. */
  line: number;
  /** The offending field of the line; `""` when the line as a whole is unusable. */
  field: string;
  issue: string;
}

/** Validation report of one upload. At most 100 errors are listed; `rejected` is the true count. */
export interface ImportReport {
  /** `null` when nothing was stored (a file rejected in strict mode). */
  batch_id: number | null;
  total_lines: number;
  accepted: number;
  rejected: number;
  errors: ImportLineError[];
}

/** One entry of the import history. */
export interface ImportBatch {
  id: number;
  filename: string;
  total_lines: number;
  accepted: number;
  rejected: number;
  uploaded_by: { id: number; display_name: string };
  created_at: string;
}

export type ItemStatus = 'open' | 'needs_adjudication' | 'resolved';

/** A row of `GET /projects/{pid}/items`. The full prompt and response are on the detail. */
export interface ItemSummary {
  id: number;
  external_id: string;
  model_label: string;
  status: ItemStatus;
  priority: number;
  reviews_needed: number;
  submitted_count: number;
  /** 0 to 1; `null` until every required review is in. */
  disagreement: number | null;
  /** The first 200 characters of the prompt. */
  prompt_preview: string;
  created_at: string;
}

/** `GET /projects/{pid}/items/{iid}`: the item with its submitted reviews and final scores. */
export interface ItemDetail extends Omit<ItemSummary, 'prompt_preview'> {
  prompt: string;
  response: string;
  metadata: Record<string, unknown>;
  reviews: {
    assignment_id: number;
    reviewer: { id: number; display_name: string };
    submitted_at: string;
    duration_seconds: number | null;
    comment: string;
    scores: { criterion_id: number; value: number; rationale: string }[];
  }[];
  final_scores: {
    criterion_id: number;
    value: number;
    source: 'consensus' | 'adjudicated';
    adjudicator_id: number | null;
    note: string;
    decided_at: string;
  }[];
}

export interface DraftScore {
  value: number | null;
  rationale: string;
}

export interface Assignment {
  id: number;
  project_id: number;
  status: 'claimed' | 'submitted' | 'released' | 'expired';
  lease_expires_at: string;
  /**
   * Whole seconds until the lease ends by the API's clock when it answered (0: passed, or not
   * claimed). The countdown is derived from this, never from `lease_expires_at` and the
   * browser's clock, which may be off by more than the lease (see `api/leaseClock.ts`).
   */
  lease_seconds_remaining: number;
  claimed_at: string;
  submitted_at: string | null;
  item: {
    id: number;
    external_id: string;
    prompt: string;
    response: string;
    /** `null` when the project is blind and the caller is a reviewer. */
    model_label: string | null;
    metadata: Record<string, unknown>;
  };
  criteria: Criterion[];
  draft: { scores: Record<string, DraftScore>; comment: string };
  /**
   * The caller released ("skipped") this item earlier. A claim hands such an item out only when
   * nothing else is left for them (SPEC 3.5.1).
   */
  skipped_before: boolean;
  /**
   * The draft was carried over from the caller's earlier assignment of this item, whose lease
   * had run out (SPEC 3.5.1). The client says so: recovered work must not appear unexplained.
   */
  draft_recovered: boolean;
}

/** Answer of `GET /projects/{pid}/queue/summary`: what is waiting for the calling reviewer. */
export interface QueueSummary {
  /** Items a claim could hand the caller now; the one they are holding is not counted. */
  available_to_me: number;
  /** How many of those the caller skipped before; a claim hands them out last. */
  skipped_by_me: number;
  submitted_by_me: number;
  /** The caller's claim in this project whose lease still runs, or `null`. */
  active_assignment_id: number | null;
}

/**
 * Body of `PUT /assignments/{aid}/draft`. Every part is optional and the stored draft is
 * replaced as a whole; text is stored as typed.
 */
export interface DraftInput {
  scores?: Record<string, { value?: number | null; rationale?: string }>;
  comment?: string;
}

/**
 * Body of `POST /assignments/{aid}/submit`: a value for every criterion of the rubric. The API
 * trims rationales and the comment before it measures and stores them.
 */
export interface SubmitInput {
  scores: Record<string, { value: number; rationale?: string }>;
  comment?: string;
}

/**
 * A row of `GET /projects/{pid}/assignments/mine`. `id` is the assignment: the whole review is
 * read with `GET /assignments/{id}`.
 */
export interface ReviewSummary {
  id: number;
  item: { id: number; external_id: string };
  submitted_at: string;
}

export interface AgreementStats {
  stats_version: number;
  computed_at: string;
  cached: boolean;
  criteria: {
    criterion_id: number;
    key: string;
    kind: 'ordinal' | 'nominal';
    alpha: number | null;
    alpha_reason: null | 'insufficient_data' | 'no_variation';
    n_items: number;
    n_ratings: number;
    value_counts: Record<string, number>;
  }[];
  reviewers: {
    user_id: number;
    display_name: string;
    n_reviews: number;
    mean_kappa: number | null;
  }[];
  pairs: { reviewer_a: number; reviewer_b: number; n_shared: number; kappa: number | null }[];
}

export interface ModelStats {
  models: {
    model_label: string;
    n_items: number;
    criteria: {
      criterion_id: number;
      n: number;
      mean: number | null;
      ci_low: number | null;
      ci_high: number | null;
      distribution: Record<string, number>;
    }[];
  }[];
}
