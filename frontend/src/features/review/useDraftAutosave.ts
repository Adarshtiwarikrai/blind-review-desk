import { useEffect, useRef, useState } from 'react';

import type { ApiError } from '../../api/errors';
import { useSaveDraft } from '../../api/hooks/assignments';
import { toDraftInput, type ReviewDraft } from './draft';
import { clearBackup, writeBackup } from './draftBackup';
import { DraftSaver, type SaveState } from './draftSaver';

interface AutosaveOptions {
  assignmentId: number;
  /** What the reviewer has entered. */
  draft: ReviewDraft;
  /** What the API holds for this assignment. */
  saved: ReviewDraft;
  /** Where the unsaved copy is kept in this browser (see `draftBackup.ts`). */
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
 * request getting through: until the API has an edit, a copy is kept in this browser; leaving
 * the workspace sends what is unsaved at once; and closing the tab meanwhile asks first.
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
  const callbacks = useRef({ mutateAsync, onRefused, backupKey });
  callbacks.current = { mutateAsync, onRefused, backupKey };

  const [saver] = useState(
    () =>
      new DraftSaver({
        assignmentId,
        saved: toDraftInput(saved),
        save: (id, input) => callbacks.current.mutateAsync({ assignmentId: id, draft: input }),
        onState: setState,
        onSaved: () => clearBackup(callbacks.current.backupKey),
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
    if (saver.dirty) writeBackup(backupKey, draft);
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
