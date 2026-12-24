import { isApiError, type ApiError } from '../../api/errors';
import { isFinalRefusal } from '../../api/hooks/assignments';
import type { DraftInput } from '../../api/types';

/** Quiet time after the last edit before the draft is sent. */
export const AUTOSAVE_DEBOUNCE_MS = 800;

/** Waits between attempts while saving keeps failing; the last one repeats. */
export const AUTOSAVE_RETRY_MS = [2_000, 5_000, 10_000, 30_000] as const;

/**
 * - `saved`: the API has everything.
 * - `saving`: an edit is waiting for the debounce, or its request is on the way.
 * - `offline`: the last attempt failed (network, 5xx); another one is scheduled. Never shown
 *   for an answer that says the assignment is not the reviewer's any more: that is `stopped`.
 * - `invalid`: the API refused the draft itself (422); the next edit tries again.
 * - `stopped`: saving is off (the lease ended, the session ended, a submit is under way, or
 *   the reviewer may no longer work on the assignment).
 */
export type SaveState = 'saved' | 'saving' | 'offline' | 'invalid' | 'stopped';

interface DraftSaverOptions {
  assignmentId: number;
  /** What the API holds when saving starts. */
  saved: DraftInput;
  save: (assignmentId: number, draft: DraftInput) => Promise<unknown>;
  onState: (state: SaveState) => void;
  /** The API has the latest draft. */
  onSaved: () => void;
  /**
   * 409: the assignment can no longer be saved to. 403 or 404: neither can anything else of
   * the reviewer's in this project. 422: the draft itself was refused.
   */
  onRefused: (error: ApiError) => void;
}

/**
 * Sends the reviewer's draft to the API: debounced, one request at a time, always the latest
 * state, retried with a backoff until it is through. It owns no React state, so the timing can
 * be reasoned about (and tested) by itself; `useDraftAutosave` connects it to the workspace.
 */
export class DraftSaver {
  private latest: DraftInput;
  private latestJson: string;
  private savedJson: string;
  private assignmentId: number;
  private timer: number | undefined;
  private inFlight = false;
  private failures = 0;
  private stopped = false;
  private attached = true;

  constructor(private readonly options: DraftSaverOptions) {
    this.assignmentId = options.assignmentId;
    this.latest = options.saved;
    this.savedJson = JSON.stringify(options.saved);
    this.latestJson = this.savedJson;
  }

  get dirty(): boolean {
    return this.latestJson !== this.savedJson;
  }

  /** The reviewer changed something (or nothing: an unchanged draft is not sent). */
  update(draft: DraftInput): void {
    this.latest = draft;
    this.latestJson = JSON.stringify(draft);
    if (this.stopped) return;
    if (!this.dirty) {
      if (!this.inFlight) this.settled();
      return;
    }
    this.emit(this.failures > 0 ? 'offline' : 'saving');
    this.schedule(AUTOSAVE_DEBOUNCE_MS);
  }

  /** No more saves until `resume`: a submit is under way, or the assignment was refused. */
  stop(): void {
    this.stopped = true;
    this.clearTimer();
    this.emit('stopped');
  }

  resume(): void {
    this.stopped = false;
    if (this.dirty) {
      this.emit('saving');
      this.schedule(AUTOSAVE_DEBOUNCE_MS);
    } else {
      this.settled();
    }
  }

  /** The item was claimed again: same entries, new assignment, which has none of them yet. */
  rebind(assignmentId: number, saved: DraftInput): void {
    this.assignmentId = assignmentId;
    this.savedJson = JSON.stringify(saved);
    this.failures = 0;
    this.stopped = false;
    if (this.dirty) {
      this.emit('saving');
      this.schedule(0);
    } else {
      this.settled();
    }
  }

  /** Try now instead of waiting out the backoff (the browser reports it is online again). */
  retryNow(): void {
    if (!this.stopped && this.dirty && this.failures > 0) this.schedule(0);
  }

  attach(): void {
    this.attached = true;
  }

  /** The workspace is closing: whatever is unsaved goes out now, without the debounce. */
  detach(): void {
    this.attached = false;
    this.clearTimer();
    if (!this.stopped && this.dirty && !this.inFlight) this.send();
  }

  private emit(state: SaveState): void {
    if (this.attached) this.options.onState(state);
  }

  private settled(): void {
    this.clearTimer();
    this.failures = 0;
    this.emit('saved');
    this.options.onSaved();
  }

  private clearTimer(): void {
    window.clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delay: number): void {
    this.clearTimer();
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      this.send();
    }, delay);
  }

  private send(): void {
    // A request is on the way: `finished` sends the newer state when it is back.
    if (this.stopped || this.inFlight || !this.dirty) return;
    const { assignmentId, latest, latestJson } = this;
    this.inFlight = true;
    this.options.save(assignmentId, latest).then(
      () => this.finished(assignmentId, latestJson, null),
      (error: unknown) => this.finished(assignmentId, latestJson, error),
    );
  }

  private finished(assignmentId: number, sentJson: string, error: unknown): void {
    this.inFlight = false;
    if (assignmentId !== this.assignmentId) {
      // An answer about the previous assignment of this item says nothing about the new one.
      if (!this.stopped && this.dirty && this.timer === undefined) this.send();
      return;
    }
    if (error === null) {
      this.savedJson = sentJson;
      this.failures = 0;
      if (!this.dirty) {
        if (!this.stopped) this.settled();
        else this.options.onSaved();
      } else if (!this.attached) {
        this.send();
      } else if (!this.stopped && this.timer === undefined) {
        this.schedule(0);
      }
      return;
    }
    // Detached: the copy in this browser stays, and there is nobody to retry for. Stopped: the
    // workspace has moved on (a submit, a skip, an ended lease) and expects this to be refused.
    if (!this.attached || this.stopped) return;

    const status = isApiError(error) ? error.status : 0;
    if (isApiError(error) && (status === 409 || status === 401 || isFinalRefusal(error))) {
      // 409: the lease ended, the review is closed or the project archived. 403, 404: the
      // reviewer was taken off the project or is no longer a reviewer in it. 401: the session
      // ended (the app is on its way to the login page). Another attempt would be refused as
      // well, so none is made: retrying is for failures that can pass (QA defect M2-D4).
      this.stop();
      if (status !== 401) this.options.onRefused(error);
    } else if (isApiError(error) && status === 422) {
      this.emit('invalid');
      this.options.onRefused(error);
    } else {
      this.failures += 1;
      this.emit('offline');
      if (this.timer === undefined) {
        const step = Math.min(this.failures, AUTOSAVE_RETRY_MS.length) - 1;
        this.schedule(AUTOSAVE_RETRY_MS[step] ?? AUTOSAVE_DEBOUNCE_MS);
      }
    }
  }
}
