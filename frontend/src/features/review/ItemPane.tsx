import type { Assignment } from '../../api/types';
import styles from './ItemPane.module.css';

function metadataText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * The item under review: the prompt and the response to judge. The model label is shown only
 * when the API sends one; in a blind project it sends `null`, and nothing here names the model.
 */
export function ItemPane({ item }: { item: Assignment['item'] }) {
  const metadata = Object.entries(item.metadata);

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- scrollable regions must be keyboard reachable (WCAG 2.1.1)
    <section className={styles.pane} aria-label="Item under review" tabIndex={0} data-scroll-region>
      <div className={styles.block}>
        <h3 className={styles.heading}>Prompt</h3>
        <p className={styles.text}>{item.prompt}</p>
      </div>
      <div className={styles.block}>
        <h3 className={styles.heading}>Response</h3>
        <p className={styles.text}>{item.response}</p>
      </div>
      {(item.model_label !== null || metadata.length > 0) && (
        <dl className={styles.facts}>
          {item.model_label !== null && (
            <div>
              <dt>Model</dt>
              <dd>{item.model_label}</dd>
            </div>
          )}
          {metadata.map(([key, value]) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{metadataText(value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
