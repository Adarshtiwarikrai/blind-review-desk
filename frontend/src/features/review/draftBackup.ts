/**
 * A copy of the reviewer's draft, kept in this browser until the review is over.
 *
 * Autosave covers the normal case. This covers the rest: a save that keeps failing, a tab closed
 * or reloaded before the debounce ran, a lease that expired, an API that for whatever reason no
 * longer has what it once confirmed. The copy is written on every edit and removed only when the
 * review has been submitted or skipped (QA defect M2-D1: it used to be removed as soon as a save
 * went through, which left nothing to fall back on). It is keyed by user and item, not
 * assignment: a reviewer who claims the same item again gets a new assignment, and must get
 * their entries back.
 */
const PREFIX = 'kd.review-draft';

export function backupKey(userId: number, itemId: number): string {
  return `${PREFIX}.${userId}.${itemId}`;
}

export interface DraftBackup {
  /** The entries, unvalidated: the caller completes them for the rubric. */
  draft: unknown;
  /** The API had confirmed exactly these entries when the copy was written. */
  saved: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stored copy, or `null`. */
export function readBackup(key: string): DraftBackup | null {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === null) return null;
    const parsed = JSON.parse(stored) as unknown;
    if (isRecord(parsed) && 'draft' in parsed && typeof parsed.saved === 'boolean') {
      return { draft: parsed.draft, saved: parsed.saved };
    }
    // A copy written before copies recorded whether they were saved held unsaved entries only.
    return { draft: parsed, saved: false };
  } catch {
    // Storage switched off, or a copy that is not JSON: there is nothing to restore.
    return null;
  }
}

export function writeBackup(key: string, draft: unknown, saved: boolean): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ draft, saved }));
  } catch {
    // Storage full or switched off: autosave still runs; only this second net is missing.
  }
}

export function clearBackup(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing was stored, then.
  }
}
