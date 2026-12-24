import { useMemo, useRef, useState } from 'react';

import type { Assignment, Criterion } from '../../api/types';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { TextArea } from '../../components/inputs';
import { CriterionCard } from './CriterionCard';
import {
  inOrder,
  scaleOptions,
  scoredCount,
  scoreOf,
  serverDraft,
  withScore,
  type ReviewDraft,
} from './draft';
import { ItemPane } from './ItemPane';
import { ShortcutHelpDialog } from './ShortcutHelpDialog';
import { useReviewShortcuts } from './useReviewShortcuts';
import styles from './Workspace.module.css';

interface WorkspaceProps {
  assignment: Assignment;
}

/**
 * The review of one item: the item on the left, the rubric on the right (one column under
 * 900 px). It is mounted once per item, so everything typed lives here until it is submitted.
 */
export function Workspace({ assignment }: WorkspaceProps) {
  const criteria = useMemo(() => inOrder(assignment.criteria), [assignment.criteria]);
  const [draft, setDraft] = useState<ReviewDraft>(() => serverDraft(assignment));
  // The criterion the number keys act on. It follows focus, and `j`/`k` move it.
  const [activeIndex, setActiveIndex] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  function changeScore(criterion: Criterion, change: Parameters<typeof withScore>[2]) {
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
          <Progress scored={scoredCount(draft, criteria)} total={criteria.length} />
        </div>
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
              onChange={(event) =>
                setDraft((current) => ({ ...current, comment: event.target.value }))
              }
            />
          )}
        </Field>
      </form>
      <ShortcutHelpDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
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
