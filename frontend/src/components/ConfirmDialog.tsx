import type { ReactNode } from 'react';

import { Alert } from './Alert';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { errorMessage } from './ErrorState';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** What will happen, and whether it can be undone. */
  children: ReactNode;
  confirmLabel: string;
  /** `danger` for actions that remove something or cannot be undone. */
  tone?: 'primary' | 'danger';
  pending?: boolean;
  /** Failure of the confirmed action; shown inside the dialog so the context is not lost. */
  error?: unknown;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before a consequential action. Focus starts on Cancel, the safe choice. */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = 'primary',
  pending = false,
  error,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant={tone} loading={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
      {error !== undefined && error !== null && (
        <Alert tone="error" role="alert">
          {errorMessage(error)}
        </Alert>
      )}
    </Dialog>
  );
}
