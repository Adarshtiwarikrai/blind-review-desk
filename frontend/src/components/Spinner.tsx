import { cx } from './cx';
import styles from './Spinner.module.css';

/** Decorative activity indicator. Pair it with text: it is hidden from assistive technology. */
export function Spinner({ className }: { className?: string }) {
  return <span className={cx(styles.spinner, className)} aria-hidden="true" />;
}
