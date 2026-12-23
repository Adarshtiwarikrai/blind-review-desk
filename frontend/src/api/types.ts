/**
 * The API contract shared by both tracks: docs/SPEC.md section 3.4, verbatim.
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

export interface DraftScore {
  value: number | null;
  rationale: string;
}

export interface Assignment {
  id: number;
  project_id: number;
  status: 'claimed' | 'submitted' | 'released' | 'expired';
  lease_expires_at: string;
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
