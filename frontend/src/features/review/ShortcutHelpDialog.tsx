import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import styles from './ShortcutHelpDialog.module.css';

interface Shortcut {
  keys: string[][];
  action: string;
}

/** The keyboard map, as docs/frontend.md lists it. Each entry of `keys` is one alternative. */
export const SHORTCUTS: Shortcut[] = [
  {
    keys: [['1'], ['…'], ['9']],
    action: 'Choose that option of the current criterion (0: the tenth)',
  },
  { keys: [['j'], ['↓']], action: 'Next criterion' },
  { keys: [['k'], ['↑']], action: 'Previous criterion' },
  { keys: [['←'], ['→']], action: 'Change the value, when a value has focus' },
  { keys: [['r']], action: 'Write the rationale of the current criterion' },
  {
    keys: [
      ['Ctrl', 'Enter'],
      ['⌘', 'Enter'],
    ],
    action: 'Submit and go to the next item (works in text fields too)',
  },
  { keys: [['s']], action: 'Skip: give the item back to the queue' },
  { keys: [['Esc']], action: 'Leave a text field, so these keys work again' },
  { keys: [['?']], action: 'Show this list' },
];

interface ShortcutHelpDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutHelpDialog({ open, onClose }: ShortcutHelpDialogProps) {
  return (
    <Dialog
      open={open}
      title="Keyboard shortcuts"
      onClose={onClose}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <p className={styles.note}>
        The current criterion is the one with the coloured bar. Single keys are off while you type
        in a text field.
      </p>
      <table className={styles.table}>
        <caption className="visually-hidden">Keyboard shortcuts of the review workspace</caption>
        <thead>
          <tr>
            <th scope="col">Keys</th>
            <th scope="col">What they do</th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUTS.map((shortcut) => (
            <tr key={shortcut.action}>
              <th scope="row">
                {shortcut.keys.map((chord, index) => (
                  <span key={chord.join('+')}>
                    {index > 0 && <span className={styles.or}> </span>}
                    {chord.map((key, part) => (
                      <span key={key}>
                        {part > 0 && '+'}
                        <kbd className={styles.key}>{key}</kbd>
                      </span>
                    ))}
                  </span>
                ))}
              </th>
              <td>{shortcut.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
