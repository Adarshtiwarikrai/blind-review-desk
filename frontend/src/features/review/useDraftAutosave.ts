import { useEffect, useRef, useState } from 'react';

import type { ApiError } from '../../api/errors';
import { useSaveDraft } from '../../api/hooks/assignments';
import { isEmptyDraft, toDraftInput, type ReviewDraft } from './draft';
import { clearBackup, writeBackup } from './draftBackup';
import { DraftSaver, type SaveState } from './draftSaver';

/** Nothing entered is nothing to keep: an untouched item leaves no copy behind. */
function keep(key: string, draft: ReviewDraft, saved: boolean): void {
  if (isEmptyDraft(draft)) clearBackup(key);
  else writeBackup(key, draft, saved);
}

interface AutosaveOptions {
  assignmentId: number;
  /** What the reviewer has entered. */
  draft: ReviewDraft;
  /** What the API holds for this assignment. */
  saved: ReviewDraft;
  /** Where the copy of the draft is kept in this browser (see `draftBackup.ts`). */
  backupKey: string;
  /** The API will not take the draft: 409 (lease ended, review closed) or 422. */
  onRefused: (error: ApiError) => void;
}

interface Autosave {
  state: SaveState;
  /** Before a submit: the scores travel with it, and a late draft save would be refused. */
  stop: () => void;
  resume: () => void;
}

/**
 * Autosave of the review draft (see `DraftSaver` for the timing). Nothing typed depends on a
 * request getting through: a copy of the draft is kept in this browser until the review is
 * over, and it records whether the API has confirmed it; leaving the workspace sends what is
 * unsaved at once; and closing the tab meanwhile asks first.
 */
export function useDraftAutosave({
  assignmentId,
  draft,
  saved,
  backupKey,
  onRefused,
}: AutosaveOptions): Autosave {
  const { mutateAsync } = useSaveDraft();
  const [state, setState] = useState<SaveState>('saved');
  const callbacks = useRef({ mutateAsync, onRefused, backupKey, draft });
  callbacks.current = { mutateAsync, onRefused, backupKey, draft };

  const [saver] = useState(
    () =>
      new DraftSaver({
        assignmentId,
        saved: toDraftInput(saved),
        save: (id, input) => callbacks.current.mutateAsync({ assignmentId: id, draft: input }),
        onState: setState,
        // The copy stays, now marked as something the API has too.
        onSaved: () => keep(callbacks.current.backupKey, callbacks.current.draft, true),
        onRefused: (error) => callbacks.current.onRefused(error),
      }),
  );

  useEffect(() => {
    saver.attach();
    const retry = () => saver.retryNow();
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      saver.detach();
    };
  }, [saver]);

  // The same item under a new assignment (claimed again after its lease ended).
  const boundTo = useRef(assignmentId);
  useEffect(() => {
    if (boundTo.current === assignmentId) return;
    boundTo.current = assignmentId;
    saver.rebind(assignmentId, toDraftInput(saved));
  }, [saver, assignmentId, saved]);

  useEffect(() => {
    saver.update(toDraftInput(draft));
    keep(backupKey, draft, !saver.dirty);
  }, [saver, draft, backupKey]);

  const unsaved = state !== 'saved';
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const [controls] = useState(() => ({
    stop: () => saver.stop(),
    resume: () => saver.resume(),
  }));
  return { state, ...controls };
}
