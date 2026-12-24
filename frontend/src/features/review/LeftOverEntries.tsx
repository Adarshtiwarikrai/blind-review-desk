import type { Assignment } from '../../api/types';
import { Button } from '../../components/Button';
import type { ReviewDraft } from './draft';
import styles from './LeftOverEntries.module.css';
import { ScoreList } from './ScoreList';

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
      <ScoreList criteria={assignment.criteria} scores={draft} />
      <div>
        <Button size="sm" onClick={onDismiss}>
          Discard these entries
        </Button>
      </div>
    </section>
  );
}
