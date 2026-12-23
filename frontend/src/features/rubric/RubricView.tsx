import type { Criterion } from '../../api/types';
import { Badge } from '../../components/Badge';
import { EmptyState } from '../../components/EmptyState';
import styles from './RubricView.module.css';

function scaleSummary(criterion: Criterion): string {
  const points = criterion.scale_max - criterion.scale_min + 1;
  return criterion.kind === 'ordinal'
    ? `Ordinal scale, ${criterion.scale_min} to ${criterion.scale_max}`
    : `Nominal, ${points} categories`;
}

/** The rubric as reviewers will see it described; nothing here can be edited. */
export function RubricView({ criteria }: { criteria: Criterion[] }) {
  if (criteria.length === 0) {
    return (
      <EmptyState
        title="No criteria yet"
        description="The owners of this project have not defined the rubric."
      />
    );
  }

  return (
    <ol className={styles.list} aria-label="Criteria">
      {criteria.map((criterion, index) => (
        <li key={criterion.id} className={styles.card}>
          <div className={styles.header}>
            <h3 className={styles.title}>
              <span className={styles.number}>{index + 1}.</span> {criterion.title}
            </h3>
            {criterion.rationale_required && <Badge tone="info">Rationale required</Badge>}
          </div>
          {criterion.description !== '' && (
            <p className={styles.description}>{criterion.description}</p>
          )}
          <dl className={styles.facts}>
            <div>
              <dt>Key</dt>
              <dd>
                <code>{criterion.key}</code>
              </dd>
            </div>
            <div>
              <dt>Scale</dt>
              <dd>{scaleSummary(criterion)}</dd>
            </div>
            <div>
              <dt>Weight</dt>
              <dd>{criterion.weight}</dd>
            </div>
          </dl>
          {criterion.labels.length > 0 && (
            <ul className={styles.labels} aria-label={`Labels of ${criterion.title}`}>
              {criterion.labels.map((label) => (
                <li key={label.value}>
                  <span className={styles.value}>{label.value}</span> {label.label}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}
