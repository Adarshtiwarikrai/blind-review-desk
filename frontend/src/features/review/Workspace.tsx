import { useMemo, useRef, useState } from 'react';

import type { ApiError } from '../../api/errors';
import type { Assignment, Criterion, Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { TextArea } from '../../components/inputs';
import { useToast } from '../../components/Toast';
import { useCurrentUser } from '../auth/CurrentUser';
import { CriterionCard } from './CriterionCard';
import {
  completeDraft,
  inOrder,
  scaleOptions,
  scoredCount,
  scoreOf,
  serverDraft,
  withScore,
  type ReviewDraft,
} from './draft';
import { backupKey, readBackup, writeBackup } from './draftBackup';
import { ItemPane } from './ItemPane';
import { LeaseTimer } from './LeaseTimer';
import { SaveStatus } from './SaveStatus';
import { ShortcutHelpDialog } from './ShortcutHelpDialog';
import { useDraftAutosave } from './useDraftAutosave';
import { useLease } from './useLease';
import { useReviewShortcuts } from './useReviewShortcuts';
import styles from './Workspace.module.css';

interface WorkspaceProps {
  project: Project;
  assignment: Assignment;
}

/**
 * The review of one item: the item on the left, the rubric on the right (one column under
 * 900 px). It is mounted once per item, so everything typed lives here until it is submitted.
 */
export function Workspace({ project, assignment }: WorkspaceProps) {
  const criteria = useMemo(() => inOrder(assignment.criteria), [assignment.criteria]);
  const user = useCurrentUser();
  const saved = useMemo(() => serverDraft(assignment), [assignment]);
  const storageKey = backupKey(user.id, assignment.item.id);
  // Entries this browser still holds for the item and the API does not (see draftBackup.ts).
  const [restored] = useState<ReviewDraft | null>(() => {
    const kept = readBackup(storageKey);
    if (kept === null) return null;
    const draft = completeDraft(kept, criteria);
    return JSON.stringify(draft) === JSON.stringify(saved) ? null : draft;
  });
  const [draft, setDraft] = useState<ReviewDraft>(() => restored ?? saved);
  const [saveRefusal, setSaveRefusal] = useState<ApiError | null>(null);
  // The lease on the item is over: nothing more can be saved to this assignment.
  const [leaseEnded, setLeaseEnded] = useState(false);
  const showToast = useToast();
  const draftRef = useRef(draft);
  draftRef.current = draft;

  /** A 409 from any call on the assignment: the item is no longer the reviewer's. */
  function onAssignmentRefused() {
    autosave.stop();
    // Everything entered so far, saved or not: a later claim of this item starts from it.
    writeBackup(storageKey, draftRef.current);
    setLeaseEnded(true);
  }

  const autosave = useDraftAutosave({
    assignmentId: assignment.id,
    draft,
    saved,
    backupKey: storageKey,
    onRefused: (error) => (error.status === 409 ? onAssignmentRefused() : setSaveRefusal(error)),
  });
  const lease = useLease({
    assignment,
    leaseMinutes: project.lease_minutes,
    paused: leaseEnded,
    onRefused: onAssignmentRefused,
  });

  async function extendLease() {
    if ((await lease.extend()) === 'failed') {
      showToast({
        tone: 'error',
        message: 'Could not extend your time: the server could not be reached.',
      });
    }
  }

  /** The countdown is at zero by this clock; the API's clock decides. */
  async function confirmLeaseEnd() {
    // No answer either way: the lease has run out as far as anyone here can tell.
    if ((await lease.extend()) === 'failed') onAssignmentRefused();
  }
  // The criterion the number keys act on. It follows focus, and `j`/`k` move it.
  const [activeIndex, setActiveIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  function changeScore(criterion: Criterion, change: Parameters<typeof withScore>[2]) {
    setSaveRefusal(null);
    setDraft((current) => withScore(current, criterion, change));
  }

  function card(index: number): HTMLElement | null {
    return formRef.current?.querySelector(`[data-criterion-index="${index}"]`) ?? null;
  }

  /** Put focus on the scale of a criterion: its chosen value, or its first when none is chosen. */
  function focusScale(index: number) {
    const radios = card(index)?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const target = Array.from(radios ?? []).find((radio) => radio.checked) ?? radios?.[0];
    target?.focus();
  }

  useReviewShortcuts({
    onOption: (position) => {
      const criterion = criteria[activeIndex];
      const option = criterion && scaleOptions(criterion)[position - 1];
      if (!criterion || !option) return;
      changeScore(criterion, { value: option.value });
      card(activeIndex)
        ?.querySelector<HTMLInputElement>(`input[type="radio"][value="${option.value}"]`)
        ?.focus();
    },
    onMove: (delta) => {
      const next = Math.min(criteria.length - 1, Math.max(0, activeIndex + delta));
      setActiveIndex(next);
      focusScale(next);
    },
    onRationale: () => card(activeIndex)?.querySelector('textarea')?.focus(),
    onHelp: () => setHelpOpen(true),
    onLeaveField: (field) => {
      const own = field.closest<HTMLElement>('[data-criterion-index]')?.dataset.criterionIndex;
      focusScale(own === undefined ? activeIndex : Number(own));
    },
  });

  return (
    <div className={styles.panes}>
      <ItemPane item={assignment.item} />
      <form
        ref={formRef}
        className={styles.rubric}
        aria-label="Your review"
        noValidate
        onSubmit={(event) => event.preventDefault()}
      >
        <div className={styles.rubricHeader}>
          <h3 className={styles.heading}>Rubric</h3>
          <div className={styles.status}>
            <Progress scored={scoredCount(draft, criteria)} total={criteria.length} />
            <SaveStatus state={autosave.state} />
          </div>
        </div>
        <LeaseTimer
          expiresAt={lease.expiresAt}
          ended={leaseEnded}
          extending={lease.extending}
          onExtend={() => void extendLease()}
          onElapsed={() => void confirmLeaseEnd()}
        />
        {leaseEnded && (
          <Alert tone="error" role="alert">
            Your time on this item has run out, so it went back to the queue. What you entered is
            kept in this browser.
          </Alert>
        )}
        {restored !== null && (
          <Alert tone="info">
            Entries from this browser that had not been saved yet were restored.
          </Alert>
        )}
        {saveRefusal !== null && (
          <Alert tone="error" role="alert">
            The draft was not saved: {refusalText(saveRefusal)} What you entered is kept in this
            browser.
          </Alert>
        )}
        <div className={styles.legend}>
          <p>
            Every criterion needs a value. <span aria-hidden="true">*</span>
            <span className="visually-hidden">An asterisk</span> marks a rationale that is required.
          </p>
          <Button
            size="sm"
            variant="ghost"
            aria-keyshortcuts="Shift+?"
            onClick={() => setHelpOpen(true)}
          >
            Keyboard shortcuts
          </Button>
        </div>
        <ol className={styles.criteria} aria-label="Criteria">
          {criteria.map((criterion, index) => (
            <CriterionCard
              key={criterion.id}
              criterion={criterion}
              index={index}
              score={scoreOf(draft, criterion)}
              active={index === activeIndex}
              onValue={(value) => changeScore(criterion, { value })}
              onRationale={(rationale) => changeScore(criterion, { rationale })}
              onActivate={() => setActiveIndex(index)}
            />
          ))}
        </ol>
        <Field
          label="Overall comment"
          hint="Optional. Anything about this item that the scores do not say."
        >
          {(control) => (
            <TextArea
              {...control}
              value={draft.comment}
              onChange={(event) => {
                setSaveRefusal(null);
                setDraft((current) => ({ ...current, comment: event.target.value }));
              }}
            />
          )}
        </Field>
      </form>
      <ShortcutHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
    </div>
  );
}

function refusalText(error: ApiError): string {
  const issues = error.details.map((detail) => detail.issue).join(' ');
  return issues === '' ? error.message : issues;
}

function Progress({ scored, total }: { scored: number; total: number }) {
  return (
    <div className={styles.progress}>
      <progress max={total} value={scored} aria-label="Criteria scored" />
      <span>
        {scored} of {total} scored
      </span>
    </div>
  );
}
