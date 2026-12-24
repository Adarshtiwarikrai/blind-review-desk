import type { Criterion } from '../../api/types';
import { inOrder, optionText, scaleOptions, scoreOf, type ReviewDraft } from './draft';
import styles from './ScoreList.module.css';

interface ScoreListProps {
  criteria: Criterion[];
  scores: ReviewDraft;
}

/** Scores to read, not to edit: each criterion with the value given and its rationale. */
export function ScoreList({ criteria, scores }: ScoreListProps) {
  return (
    <dl className={styles.scores}>
      {inOrder(criteria).map((criterion) => {
        const score = scoreOf(scores, criterion);
        const option = scaleOptions(criterion).find(({ value }) => value === score.value);
        return (
          <div key={criterion.id} className={styles.score}>
            <dt>{criterion.title}</dt>
            <dd>
              <span className={styles.value}>
                {option ? optionText(criterion, option) : 'No value'}
              </span>
              {score.rationale.trim() !== '' && (
                <span className={styles.text}>{score.rationale}</span>
              )}
            </dd>
          </div>
        );
      })}
      {scores.comment.trim() !== '' && (
        <div className={styles.score}>
          <dt>Overall comment</dt>
          <dd>
            <span className={styles.text}>{scores.comment}</span>
          </dd>
        </div>
      )}
    </dl>
  );
}
