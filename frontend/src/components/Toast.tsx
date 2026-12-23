import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { cx } from './cx';
import styles from './Toast.module.css';

type ToastTone = 'success' | 'error';

interface ToastInput {
  tone: ToastTone;
  message: string;
}

interface ToastEntry extends ToastInput {
  id: number;
}

/** A success toast confirms something already visible on the page, so it may leave by itself. */
export const TOAST_DURATION_MS = 6000;

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);

/** Returns `showToast`. Messages are announced politely and never take focus. */
export function useToast(): (toast: ToastInput) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast must be used inside <ToastProvider>');
  return show;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setToasts((current) => [...current, { ...toast, id }]);
      // Errors stay until dismissed: the user must not miss them.
      if (toast.tone === 'success') {
        timers.current.set(
          id,
          window.setTimeout(() => dismiss(id), TOAST_DURATION_MS),
        );
      }
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);

  const region = useMemo(
    () => (
      // The live region is always in the DOM: one that appears together with its first message
      // is not announced reliably.
      <div className={styles.region} role="region" aria-label="Notifications">
        <ul className={styles.list} aria-live="polite" aria-relevant="additions">
          {toasts.map((toast) => (
            <li key={toast.id} className={cx(styles.toast, styles[toast.tone])}>
              <p>
                <strong>{toast.tone === 'error' ? 'Error' : 'Done'}:</strong> {toast.message}
              </p>
              <button
                type="button"
                className={styles.dismiss}
                aria-label="Dismiss notification"
                onClick={() => dismiss(toast.id)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path
                    d="M3.5 3.5l9 9m0-9l-9 9"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </li>
          ))}
        </ul>
      </div>
    ),
    [toasts, dismiss],
  );

  return (
    <ToastContext.Provider value={show}>
      {children}
      {region}
    </ToastContext.Provider>
  );
}
