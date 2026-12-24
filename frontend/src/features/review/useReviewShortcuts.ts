import { useEffect, useRef } from 'react';

export interface ShortcutHandlers {
  /** A digit: the n-th option of the scale (1 to 9, and 10 for the key `0`). */
  onOption: (position: number) => void;
  /** `j` / Down (+1) and `k` / Up (-1). */
  onMove: (delta: 1 | -1) => void;
  /** `r`. */
  onRationale: () => void;
  /** `s`. */
  onSkip: () => void;
  /** Ctrl+Enter or Cmd+Enter, from anywhere in the page, text fields included. */
  onSubmit: () => void;
  /** `?`. */
  onHelp: () => void;
  /** Esc inside a text field: the reviewer wants the shortcuts back. */
  onLeaveField: (field: HTMLElement) => void;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

/** Whether typing in `target` produces text, so a letter or digit there is not a shortcut. */
export function isTextField(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type);
  return target.isContentEditable;
}

/**
 * The keyboard map of the review workspace (docs/SPEC.md, Milestone 2; listed for the reviewer
 * in the `?` dialog). The keys are plain letters and digits, so they are off wherever those
 * keys already mean something:
 *
 * - while typing in a text field, where only Esc is handled (it hands the keys back) and the
 *   submit chord, which is not a character and is what a reviewer presses after the last word;
 * - while a dialog is open, which has its own keys;
 * - with Ctrl, Alt or Cmd held, which belong to the browser and the screen reader;
 * - Up and Down inside the scrollable item pane, where they scroll.
 *
 * On a radio button Up and Down move between criteria (Left and Right still change the value):
 * the rubric is a column of criteria, and the spec gives those keys to that movement.
 */
export function useReviewShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[role="dialog"]')) return;
      const { target, key } = event;

      if (key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        event.preventDefault();
        if (!event.repeat) latest.current.onSubmit();
        return;
      }
      if (isTextField(target)) {
        if (key === 'Escape') {
          // Handled here, so the same key press does not also dismiss a notification.
          event.preventDefault();
          latest.current.onLeaveField(target);
        }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;

      const act = (run: () => void) => {
        event.preventDefault();
        run();
      };
      if (/^[0-9]$/.test(key)) {
        act(() => latest.current.onOption(key === '0' ? 10 : Number(key)));
      } else if (key === 'j' || key === 'k') {
        act(() => latest.current.onMove(key === 'j' ? 1 : -1));
      } else if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (target instanceof Element && target.closest('[data-scroll-region]')) return;
        act(() => latest.current.onMove(key === 'ArrowDown' ? 1 : -1));
      } else if (key === 'r') {
        act(() => latest.current.onRationale());
      } else if (key === 's' && !event.repeat) {
        act(() => latest.current.onSkip());
      } else if (key === '?' && !event.repeat) {
        act(() => latest.current.onHelp());
      }
    }
    // Capture phase: this runs before the page-wide Escape handler of the notifications.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);
}
