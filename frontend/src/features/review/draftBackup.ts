/**
 * A copy of a draft the API does not have yet, kept in this browser.
 *
 * Autosave covers the normal case. This covers the rest: a save that keeps failing, a tab closed
 * or reloaded before the debounce ran, a lease that expired. The copy is written on every edit
 * that is not saved yet and removed as soon as the API has it, so it only ever holds work that
 * would otherwise be lost. It is keyed by user and item (not assignment): a reviewer who claims
 * the same item again gets a new assignment, and must get their entries back.
 */
const PREFIX = 'kd.review-draft';

export function backupKey(userId: number, itemId: number): string {
  return `${PREFIX}.${userId}.${itemId}`;
}

/** The stored copy, unvalidated (the caller completes it for the rubric), or `null`. */
export function readBackup(key: string): unknown {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? null : (JSON.parse(stored) as unknown);
  } catch {
    // Storage switched off, or a copy that is not JSON: there is nothing to restore.
    return null;
  }
}

export function writeBackup(key: string, draft: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(draft));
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
