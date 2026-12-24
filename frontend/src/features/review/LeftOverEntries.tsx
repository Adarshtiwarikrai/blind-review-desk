import type { Assignment } from '../../api/types';
import { Button } from '../../components/Button';
import { inOrder, optionText, scaleOptions, scoreOf, type ReviewDraft } from './draft';
import styles from './LeftOverEntries.module.css';

export interface LeftOver {
  /** The assignment whose lease ran out. */
  assignment: Assignment;
  draft: ReviewDraft;
}

interface LeftOverEntriesProps {
  leftOver: LeftOver;
  onDismiss: () => void;
}

/**
 * What a reviewer had entered for an item they could not get back: after its lease ran out
 * another reviewer took the open slot. The review cannot be submitted any more, but the text
 * is theirs, so it stays on screen until they say they are done with it.
 */
export function LeftOverEntries({ leftOver, onDismiss }: LeftOverEntriesProps) {
  const { assignment, draft } = leftOver;
  const name = assignment.item.external_id;

  return (
    <section className={styles.panel} aria-label={`Your entries for item ${name}`}>
      <p>
        <strong>Item {name} could not be claimed again:</strong> it is no longer open to you. This
        is what you had entered for it.
      </p>
      <dl className={styles.entries}>
        {inOrder(assignment.criteria).map((criterion) => {
          const score = scoreOf(draft, criterion);
          const option = scaleOptions(criterion).find(({ value }) => value === score.value);
          return (
            <div key={criterion.id}>
              <dt>{criterion.title}</dt>
              <dd>
                {option ? optionText(criterion, option) : 'No value'}
                {score.rationale.trim() !== '' && (
                  <span className={styles.text}> — {score.rationale}</span>
                )}
              </dd>
            </div>
          );
        })}
        {draft.comment.trim() !== '' && (
          <div>
            <dt>Overall comment</dt>
            <dd className={styles.text}>{draft.comment}</dd>
          </div>
        )}
      </dl>
      <div>
        <Button size="sm" onClick={onDismiss}>
          Discard these entries
        </Button>
      </div>
    </section>
  );
}
