import { forwardRef, type ButtonHTMLAttributes, type MouseEvent } from 'react';

import styles from './Button.module.css';
import { cx } from './cx';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
export type ButtonSize = 'md' | 'sm';

/** Class names of a button, for links that should look like one. */
export function buttonClassName(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md') {
  return cx(styles.button, styles[variant], styles[size]);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /**
   * Shows a spinner and ignores clicks. The button stays focusable (`aria-disabled`, not
   * `disabled`) so keyboard focus is not thrown back to the top of the page mid-request.
   */
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    type = 'button',
    className,
    onClick,
    children,
    ...rest
  },
  ref,
) {
  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (loading) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  }

  return (
    <button
      ref={ref}
      type={type}
      className={cx(buttonClassName(variant, size), className)}
      aria-disabled={loading || undefined}
      aria-busy={loading || undefined}
      onClick={handleClick}
      {...rest}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
});
