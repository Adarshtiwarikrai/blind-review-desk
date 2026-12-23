import { useId, type ReactNode } from 'react';

import { cx } from './cx';
import styles from './Field.module.css';

/** Attributes the control inside a `Field` must spread so it is tied to its label and messages. */
export interface FieldControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
  'aria-required': true | undefined;
}

interface FieldProps {
  label: ReactNode;
  /** Help text, announced with the control. */
  hint?: ReactNode;
  /** Validation message. Its presence marks the control invalid. */
  error?: string;
  required?: boolean;
  className?: string;
  children: (control: FieldControlProps) => ReactNode;
}

/**
 * A labelled form control with optional hint and error text. The hint and the error are linked
 * to the control through `aria-describedby`, so a screen reader reads them when it gets focus.
 */
export function Field({ label, hint, error, required = false, className, children }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = cx(hint !== undefined && hintId, error !== undefined && errorId);

  return (
    <div className={cx(styles.field, className)}>
      <label className={styles.label} htmlFor={id}>
        {label}
        {required && (
          <span className={styles.required} aria-hidden="true">
            {' '}
            *
          </span>
        )}
      </label>
      {hint !== undefined && (
        <p className={styles.hint} id={hintId}>
          {hint}
        </p>
      )}
      {children({
        id,
        'aria-describedby': describedBy === '' ? undefined : describedBy,
        'aria-invalid': error !== undefined ? true : undefined,
        'aria-required': required ? true : undefined,
      })}
      {error !== undefined && (
        <p className={styles.error} id={errorId}>
          <ErrorIcon />
          {error}
        </p>
      )}
    </div>
  );
}

/** Errors are never signalled by colour alone: the icon carries the meaning too. */
export function ErrorIcon() {
  return (
    <svg className={styles.icon} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1Zm-.75 3.5h1.5v5h-1.5v-5Zm.75 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z"
      />
    </svg>
  );
}
