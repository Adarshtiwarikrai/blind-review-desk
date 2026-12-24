import { forwardRef, useId, type InputHTMLAttributes } from 'react';

import { ErrorIcon } from '../../components/Field';
import { Checkbox } from '../../components/inputs';
import styles from './UserDialogs.module.css';

interface AdminChoiceProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** Why the API refused the choice, for example `cannot_demote_self`. */
  error?: string;
}

/** The administrator flag of an account, with room for the message of a refusal. */
export const AdminChoice = forwardRef<HTMLInputElement, AdminChoiceProps>(function AdminChoice(
  { error, ...rest },
  ref,
) {
  const errorId = useId();
  return (
    <div className={styles.choice}>
      <Checkbox
        ref={ref}
        label="Administrator (manages users and sees every project)"
        aria-describedby={error !== undefined ? errorId : undefined}
        aria-invalid={error !== undefined ? true : undefined}
        {...rest}
      />
      {error !== undefined && (
        <p className={styles.error} id={errorId}>
          <ErrorIcon />
          {error}
        </p>
      )}
    </div>
  );
});
