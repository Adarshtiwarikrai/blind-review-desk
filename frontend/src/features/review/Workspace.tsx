import { useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link } from 'react-router-dom';

import { isApiError, type ApiError } from '../../api/errors';
import {
  ASSIGNMENT_CLOSED,
  fetchAssignment,
  isFinalRefusal,
  PROJECT_ARCHIVED,
  useReleaseAssignment,
  useSubmitAssignment,
} from '../../api/hooks/assignments';
import type { Assignment, Criterion, DraftScore, Project } from '../../api/types';
import { Alert } from '../../components/Alert';
import { Button, buttonClassName } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { errorMessage } from '../../components/ErrorState';
import { Field } from '../../components/Field';
import { TextArea } from '../../components/inputs';
import { useToast } from '../../components/Toast';
import { useCurrentUser } from '../auth/CurrentUser';
import { CriterionCard } from './CriterionCard';
import {
  COMMENT_FIELD,
  completeDraft,
  fieldOrder,
  inOrder,
  isEmptyDraft,
  rationaleField,
  scaleOptions,
  scoredCount,
  scoreOf,
  serverDraft,
  serverFieldErrors,
  toSubmitInput,
  validateDraft,
  valueField,
  withScore,
  type FieldErrors,
  type ReviewDraft,
} from './draft';
import { backupKey, clearBackup, readBackup, writeBackup } from './draftBackup';
import { ItemPane } from './ItemPane';
import { LeaseExpiredDialog } from './LeaseExpiredDialog';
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
  /** The review is in: the page moves on to the next item. */
  onSubmitted: (assignment: Assignment) => void;
  /** The item went back to the queue at the reviewer's request. */
  onSkipped: (assignment: Assignment) => void;
  /** The API says this review is in already (submitted from another tab). */
  onAlreadySubmitted: (assignment: Assignment) => void;
  /**
   * The lease ran out and the reviewer wants the item back. Resolves when a claim was answered:
   * `true` when it handed out this item again, `false` for another item or none (the page deals
   * with those). Rejects when the claim failed.
   */
  onClaimAgain: (assignment: Assignment, draft: ReviewDraft) => Promise<boolean>;
  /** The reviewer leaves an expired review for the queue page. */
  onLeave: () => void;
}

/**
 * The review of one item: the item on the left, the rubric on the right (one column under
 * 900 px). It is mounted once per item, so everything typed lives here until it is submitted.
 */
export function Workspace({
  project,
  assignment,
  onSubmitted,
  onSkipped,
  onAlreadySubmitted,
  onClaimAgain,
  onLeave,
}: WorkspaceProps) {
  const criteria = useMemo(() => inOrder(assignment.criteria), [assignment.criteria]);
  const user = useCurrentUser();
  const showToast = useToast();
  const saved = useMemo(() => serverDraft(assignment), [assignment]);
  const storageKey = backupKey(user.id, assignment.item.id);
  // Entries this browser holds for the item and the API does not (see draftBackup.ts).
  const [restored] = useState<ReviewDraft | null>(() => {
    const kept = readBackup(storageKey);
    if (kept === null) return null;
    const local = completeDraft(kept.draft, criteria);
    if (JSON.stringify(local) === JSON.stringify(saved)) return null;
    // The API had confirmed this copy and holds something else now: the draft was changed
    // somewhere else since (another browser), and that is the newer one. An API that holds
    // nothing has lost it, however that happened, and the copy is all there is.
    if (kept.saved && !isEmptyDraft(saved)) return null;
    return local;
  });
  const [draft, setDraft] = useState<ReviewDraft>(() => restored ?? saved);
  // The API carried the draft over from the reviewer's expired assignment of this item. Said
  // when the item is opened that way; after a re-claim on this page the entries never left.
  const [openedWithRecoveredDraft] = useState(assignment.draft_recovered && restored === null);
  // The reviewer can go back to what the API holds, for as long as nothing else was changed.
  const [showingRestored, setShowingRestored] = useState(restored !== null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const [errors, setErrors] = useState<FieldErrors>({});
  /** What stopped a submit or a save and belongs to no single field. */
  const [formError, setFormError] = useState<string | null>(null);
  // The lease on the item is over: nothing more can be saved to this assignment.
  const [leaseEnded, setLeaseEnded] = useState(false);
  // ...because the item was released from somewhere else, not because time ran out.
  const [releasedElsewhere, setReleasedElsewhere] = useState(false);
  // The reviewer may no longer work on the item at all, and claiming again would not help.
  const [gone, setGone] = useState<string | null>(null);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [claim, setClaim] = useState<{ pending: boolean; error: unknown }>({
    pending: false,
    error: null,
  });
  // The criterion the number keys act on. It follows focus, and `j`/`k` move it.
  const [activeIndex, setActiveIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // Submitted or skipped: late answers about this assignment no longer matter.
  const finished = useRef(false);

  const submit = useSubmitAssignment(project.id);
  const release = useReleaseAssignment(project.id);

  /**
   * A 409 from any call on the assignment: the item is no longer the reviewer's. Saving stops,
   * everything entered so far (saved or not) is copied to this browser, so that a later claim
   * of the item starts from it, and the recovery dialog explains what happened.
   */
  function onAssignmentRefused(error?: ApiError) {
    if (finished.current) return;
    if (error && isFinalRefusal(error)) return onAssignmentGone(error);
    autosave.stop();
    writeBackup(storageKey, draftRef.current, false);
    const explain = (released = false) => {
      if (finished.current) return;
      setHelpOpen(false);
      setConfirmingSkip(false);
      setReleasedElsewhere(released);
      setLeaseEnded(true);
      setRecoveryOpen(true);
    };
    if (error?.code !== ASSIGNMENT_CLOSED) return explain();
    // "Closed" does not say how. Given back from another tab is told as what it is, with the
    // same way out as a lease that ran out; submitted means this review went in from somewhere
    // else and there is nothing to redo.
    fetchAssignment(assignment.id).then(
      (current) => {
        if (current.status !== 'submitted') return explain(current.status === 'released');
        if (finished.current) return;
        finished.current = true;
        clearBackup(storageKey);
        onAlreadySubmitted(assignment);
      },
      () => explain(),
    );
  }

  /**
   * 403, 404 or "project archived" from any call on the assignment: it is not the reviewer's
   * to work on any more, for good. Nothing is retried and nothing can be claimed again; the
   * page says why, and what was typed stays on it (and in this browser) so it can be copied.
   */
  function onAssignmentGone(error: ApiError) {
    if (finished.current) return;
    autosave.stop();
    writeBackup(storageKey, draftRef.current, false);
    setHelpOpen(false);
    setConfirmingSkip(false);
    setRecoveryOpen(false);
    setFormError(null);
    setGone(
      error.code === PROJECT_ARCHIVED
        ? 'This project was archived.'
        : error.status === 403
          ? 'You are no longer a reviewer in this project.'
          : 'You are no longer a member of this project.',
    );
  }

  function claimAgain() {
    if (claim.pending) return;
    setClaim({ pending: true, error: null });
    onClaimAgain(assignment, draftRef.current).then(
      (sameItem) => {
        setClaim({ pending: false, error: null });
        // Another item, or none: the page replaces this workspace and shows the entries itself.
        if (!sameItem) return;
        setLeaseEnded(false);
        setReleasedElsewhere(false);
        setRecoveryOpen(false);
        setFormError(null);
        // The entries on this page are the draft of the new assignment (`useDraftAutosave`
        // moves over to it and saves them at once).
        autosave.resume();
        showToast({
          tone: 'success',
          message: 'You have the item again. What you had entered is still here.',
        });
      },
      (error: unknown) => setClaim({ pending: false, error }),
    );
  }

  /** Put the `details` of a 422 on their fields; what has no field goes above the buttons. */
  function showServerErrors(error: ApiError, prefix: string, focus: boolean) {
    const { fields, other } = serverFieldErrors(error.details, criteria);
    setErrors((current) => ({ ...current, ...fields }));
    const general =
      Object.keys(fields).length === 0 && other.length === 0 ? [error.message] : other;
    setFormError(general.length === 0 ? null : `${prefix} ${general.join(' ')}`);
    if (focus) focusFirstError(fields);
  }

  const autosave = useDraftAutosave({
    assignmentId: assignment.id,
    draft,
    saved,
    backupKey: storageKey,
    onRefused: (error) => {
      if (error.status === 409 || isFinalRefusal(error)) onAssignmentRefused(error);
      // Focus stays where the reviewer is typing: the message appears on the field instead.
      else if (!finished.current) showServerErrors(error, 'The draft was not saved:', false);
    },
  });
  const lease = useLease({
    assignment,
    leaseMinutes: project.lease_minutes,
    paused: leaseEnded || gone !== null || submit.isPending || release.isPending,
    onRefused: onAssignmentRefused,
    onGone: onAssignmentGone,
  });

  async function extendLease() {
    if ((await lease.extend()) === 'failed') {
      showToast({
        tone: 'error',
        message: 'Could not extend your time: the server could not be reached.',
      });
    }
  }

  /** The countdown is at zero; the API decides whether the lease is over. */
  async function confirmLeaseEnd() {
    // No answer either way: the lease has run out as far as anyone here can tell. (When the
    // API was asked a moment ago, it is not asked again: the next regular heartbeat will.)
    if ((await lease.extend({ automatic: true })) === 'failed') onAssignmentRefused();
  }

  // --- Entering ---------------------------------------------------------------------------------

  function clearError(field: string) {
    setFormError(null);
    setErrors((current) => {
      if (!(field in current)) return current;
      const rest = { ...current };
      delete rest[field];
      return rest;
    });
  }

  function changeScore(criterion: Criterion, change: Partial<DraftScore>) {
    clearError('value' in change ? valueField(criterion) : rationaleField(criterion));
    setDraft((current) => withScore(current, criterion, change));
  }

  /** Drop what this browser had kept and go back to the draft the API holds. */
  function useSavedDraft() {
    // Rendered at once, so that focus can go to the form as it now is: the first criterion,
    // on its chosen value if it has one (a radio group is entered at the checked option).
    flushSync(() => {
      setShowingRestored(false);
      setErrors({});
      setFormError(null);
      setDraft(saved);
    });
    const first = formRef.current?.querySelector('[data-criterion-index="0"]');
    (
      first?.querySelector<HTMLElement>('input:checked') ??
      first?.querySelector<HTMLElement>('input')
    )?.focus();
  }

  function changeComment(comment: string) {
    clearError(COMMENT_FIELD);
    setDraft((current) => ({ ...current, comment }));
  }

  // --- Focus ------------------------------------------------------------------------------------

  function card(index: number): HTMLElement | null {
    return formRef.current?.querySelector(`[data-criterion-index="${index}"]`) ?? null;
  }

  /** Put focus on the scale of a criterion: its chosen value, or its first when none is chosen. */
  function focusScale(index: number) {
    const radios = card(index)?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const target = Array.from(radios ?? []).find((radio) => radio.checked) ?? radios?.[0];
    target?.focus();
  }

  function focusFirstError(found: FieldErrors) {
    const field = fieldOrder(criteria).find((name) => name in found);
    if (field === undefined) return;
    if (field === COMMENT_FIELD) {
      formRef.current?.querySelector<HTMLElement>('[data-comment]')?.focus();
      return;
    }
    const index = criteria.findIndex(
      (criterion) => valueField(criterion) === field || rationaleField(criterion) === field,
    );
    if (field.endsWith('.value')) focusScale(index);
    else card(index)?.querySelector('textarea')?.focus();
  }

  // --- Submit and skip --------------------------------------------------------------------------

  function submitReview() {
    if (submit.isPending || release.isPending || finished.current || gone !== null) return;
    if (leaseEnded) {
      setRecoveryOpen(true);
      return;
    }
    const found = validateDraft(draft, criteria);
    setErrors(found);
    const count = Object.keys(found).length;
    if (count > 0) {
      setFormError(
        `Not submitted: ${count === 1 ? '1 field needs' : `${count} fields need`} your attention.`,
      );
      focusFirstError(found);
      return;
    }
    setFormError(null);
    // The scores travel with the submit; a draft save arriving after it would be refused.
    autosave.stop();
    submit.mutate(
      { assignmentId: assignment.id, input: toSubmitInput(draft, criteria) },
      {
        onSuccess: () => {
          finished.current = true;
          clearBackup(storageKey);
          onSubmitted(assignment);
        },
        onError: (error) => {
          if (isApiError(error) && (error.status === 409 || isFinalRefusal(error))) {
            onAssignmentRefused(error);
            return;
          }
          autosave.resume();
          if (isApiError(error) && error.status === 422) {
            showServerErrors(error, 'Not submitted:', true);
          } else {
            setFormError(
              `Not submitted: ${errorMessage(error)} What you entered is kept; submit again when you are ready.`,
            );
          }
        },
      },
    );
  }

  function requestSkip() {
    if (submit.isPending || release.isPending || finished.current || gone !== null) return;
    if (isEmptyDraft(draft)) skip();
    else setConfirmingSkip(true);
  }

  function skip() {
    const done = () => {
      finished.current = true;
      clearBackup(storageKey);
      onSkipped(assignment);
    };
    // Its lease is over, so the item is back in the queue already: that is what skipping asks for.
    if (leaseEnded) return done();
    autosave.stop();
    release.mutate(assignment.id, {
      onSuccess: done,
      onError: (error) => {
        if (isApiError(error) && isFinalRefusal(error)) return onAssignmentGone(error);
        if (isApiError(error) && error.status === 409) return done();
        autosave.resume();
        if (!confirmingSkip) {
          showToast({ tone: 'error', message: `Could not skip: ${errorMessage(error)}` });
        }
      },
    });
  }

  function closeSkipDialog() {
    setConfirmingSkip(false);
    release.reset();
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
    onSkip: requestSkip,
    onSubmit: submitReview,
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
        // Nothing submits this form implicitly: a stray Enter must not end a review.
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
          ended={leaseEnded || gone !== null}
          extending={lease.extending}
          onExtend={() => void extendLease()}
          onElapsed={() => void confirmLeaseEnd()}
        />
        {gone !== null && (
          <Alert tone="error" role="alert" className={styles.expired}>
            <span>
              {gone} Nothing more can be saved or submitted for this item. What you entered is still
              shown below, so that you can copy it.
            </span>
            <Link className={buttonClassName('secondary', 'sm')} to="/projects">
              Back to your projects
            </Link>
          </Alert>
        )}
        {leaseEnded && gone === null && (
          <Alert tone="warning" className={styles.expired}>
            <span>
              {releasedElsewhere
                ? 'This item was given back from another tab or device.'
                : 'Your time on this item ran out.'}{' '}
              What you entered is kept, but it cannot be saved or submitted
              {releasedElsewhere ? '.' : ' until you claim the item again.'}
            </span>
            <Button size="sm" loading={claim.pending} onClick={claimAgain}>
              {releasedElsewhere ? 'Next item' : 'Claim again'}
            </Button>
          </Alert>
        )}
        {assignment.skipped_before && (
          <Alert tone="info">
            You skipped this item earlier. It is back because no other item is left for you. Review
            it now, or skip it again to leave it for another reviewer.
          </Alert>
        )}
        {openedWithRecoveredDraft && (
          <Alert tone="info">
            You ran out of time on this item earlier. The draft you had saved then was restored.
          </Alert>
        )}
        {showingRestored && (
          <Alert tone="info" className={styles.restored}>
            <span>Entries kept in this browser, which the server did not have, were restored.</span>
            {!isEmptyDraft(saved) && (
              <Button size="sm" onClick={useSavedDraft}>
                Use the saved draft instead
              </Button>
            )}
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
              valueError={errors[valueField(criterion)]}
              rationaleError={errors[rationaleField(criterion)]}
              onValue={(value) => changeScore(criterion, { value })}
              onRationale={(rationale) => changeScore(criterion, { rationale })}
              onActivate={() => setActiveIndex(index)}
            />
          ))}
        </ol>
        <Field
          label="Overall comment"
          hint="Optional. Anything about this item that the scores do not say."
          error={errors[COMMENT_FIELD]}
        >
          {(control) => (
            <TextArea
              {...control}
              data-comment
              value={draft.comment}
              onChange={(event) => changeComment(event.target.value)}
            />
          )}
        </Field>
        <div className={styles.actions}>
          {formError !== null && (
            <Alert tone="error" role="alert" className={styles.formError}>
              {formError}
            </Alert>
          )}
          <Button
            aria-keyshortcuts="S"
            loading={release.isPending}
            disabled={gone !== null}
            onClick={requestSkip}
          >
            Skip
          </Button>
          <Button
            variant="primary"
            aria-keyshortcuts="Control+Enter Meta+Enter"
            loading={submit.isPending}
            disabled={gone !== null}
            onClick={submitReview}
          >
            Submit and next
          </Button>
        </div>
      </form>
      <ShortcutHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <LeaseExpiredDialog
        open={recoveryOpen}
        released={releasedElsewhere}
        claiming={claim.pending}
        error={claim.error}
        onClaimAgain={claimAgain}
        onLeave={onLeave}
        onClose={() => setRecoveryOpen(false)}
      />
      <ConfirmDialog
        open={confirmingSkip}
        title="Skip this item?"
        confirmLabel="Skip item"
        tone="danger"
        pending={release.isPending}
        error={release.error}
        onCancel={closeSkipDialog}
        onConfirm={skip}
      >
        <p>
          The item goes back to the queue for other reviewers, and what you entered for it is
          discarded. You are handed it again only when no other item is left for you.
        </p>
      </ConfirmDialog>
    </div>
  );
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
