import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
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

/** More than this many at once is a wall, not a notification: the oldest make room. */
export const MAX_TOASTS = 3;

/** Space the page keeps free under its content while toasts are shown (see `ToastProvider`). */
const INSET_PROPERTY = '--toast-inset';

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);

/** Returns `showToast`. Messages are announced politely and never take focus. */
export function useToast(): (toast: ToastInput) => void {
  const show = useContext(ToastContext);
  if (!show) throw new Error('useToast must be used inside <ToastProvider>');
  return show;
}

/**
 * Toasts float over the bottom of the page, so they must never trap what is underneath:
 *
 * - An error stays until it is dismissed. An error that vanishes on a timer is one that
 *   slower readers and screen-magnifier users never get to read (WCAG 2.2.1).
 * - Because it stays, it must be easy to remove: Escape dismisses the newest toast from
 *   anywhere on the page (an open dialog keeps Escape for itself), besides its own button.
 * - While toasts are shown the page keeps that much room free below its content, so a control
 *   under a toast can always be scrolled clear of it (WCAG 2.4.11).
 * - The same message is never stacked twice and at most `MAX_TOASTS` are shown, so repeating
 *   a failing action cannot bury the page.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());
  const regionRef = useRef<HTMLDivElement>(null);

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      setToasts((current) =>
        [
          ...current.filter(
            (shown) => shown.tone !== toast.tone || shown.message !== toast.message,
          ),
          { ...toast, id },
        ].slice(-MAX_TOASTS),
      );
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

  // A toast that was replaced or pushed out no longer needs its timer.
  useEffect(() => {
    const shown = new Set(toasts.map((toast) => toast.id));
    timers.current.forEach((timer, id) => {
      if (shown.has(id)) return;
      window.clearTimeout(timer);
      timers.current.delete(id);
    });
  }, [toasts]);

  const newestId = toasts[toasts.length - 1]?.id;
  useEffect(() => {
    if (newestId === undefined) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // An open dialog closes on Escape; one key press must not do two things.
      if (document.querySelector('[role="dialog"]')) return;
      if (newestId !== undefined) dismiss(newestId);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [newestId, dismiss]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const region = regionRef.current;
    if (toasts.length === 0 || !region) {
      root.style.removeProperty(INSET_PROPERTY);
      return;
    }
    // From the top of the stack to the bottom of the viewport: what the toasts cover.
    const reserve = () => {
      const covered = Math.max(0, window.innerHeight - region.getBoundingClientRect().top);
      root.style.setProperty(INSET_PROPERTY, `${Math.ceil(covered)}px`);
    };
    reserve();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reserve);
    observer.observe(region);
    return () => observer.disconnect();
  }, [toasts]);

  useEffect(
    () => () => {
      document.documentElement.style.removeProperty(INSET_PROPERTY);
    },
    [],
  );

  const region = useMemo(
    () => (
      // The live region is always in the DOM: one that appears together with its first message
      // is not announced reliably.
      <div ref={regionRef} className={styles.region} role="region" aria-label="Notifications">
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
                aria-keyshortcuts={toast.id === newestId ? 'Escape' : undefined}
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
    [toasts, newestId, dismiss],
  );

  return (
    <ToastContext.Provider value={show}>
      {children}
      {region}
    </ToastContext.Provider>
  );
}
