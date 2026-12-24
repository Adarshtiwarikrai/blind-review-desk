import { useMemo, useState } from 'react';

import type { Assignment, Criterion } from '../../api/types';
import { Field } from '../../components/Field';
import { TextArea } from '../../components/inputs';
import { CriterionCard } from './CriterionCard';
import { inOrder, scoredCount, scoreOf, serverDraft, withScore, type ReviewDraft } from './draft';
import { ItemPane } from './ItemPane';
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
  const [activeIndex, setActiveIndex] = useState(0);

  function changeScore(criterion: Criterion, change: Parameters<typeof withScore>[2]) {
    setDraft((current) => withScore(current, criterion, change));
  }

  return (
    <div className={styles.panes}>
      <ItemPane item={assignment.item} />
      <form
        className={styles.rubric}
        aria-label="Your review"
        noValidate
        onSubmit={(event) => event.preventDefault()}
      >
        <div className={styles.rubricHeader}>
          <h3 className={styles.heading}>Rubric</h3>
          <Progress scored={scoredCount(draft, criteria)} total={criteria.length} />
        </div>
        <p className={styles.legend}>
          Every criterion needs a value. <span aria-hidden="true">*</span>
          <span className="visually-hidden">An asterisk</span> marks a rationale that is required.
        </p>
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
