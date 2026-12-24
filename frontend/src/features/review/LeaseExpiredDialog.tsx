import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { errorMessage } from '../../components/ErrorState';

interface LeaseExpiredDialogProps {
  open: boolean;
  /** A claim is on its way. */
  claiming: boolean;
  /** Why the last attempt to claim again failed. */
  error: unknown;
  onClaimAgain: () => void;
  /** Back to the queue page; the entries stay in this browser. */
  onLeave: () => void;
  /** Esc or the close button: stay on the page and decide later. */
  onClose: () => void;
}

/**
 * Explains an expired lease instead of failing silently, and offers the way back: claim the
 * item again. Nothing the reviewer entered is gone, and the dialog says so first.
 */
export function LeaseExpiredDialog({
  open,
  claiming,
  error,
  onClaimAgain,
  onLeave,
  onClose,
}: LeaseExpiredDialogProps) {
  return (
    <Dialog
      open={open}
      title="Your time on this item ran out"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onLeave}>Back to your queue</Button>
          <Button variant="primary" loading={claiming} onClick={onClaimAgain} data-autofocus>
            Claim again
          </Button>
        </>
      }
    >
      <p>
        <strong>Nothing you entered is lost.</strong> Your scores and notes are still on this page
        and are kept in this browser.
      </p>
      <p>
        An item is reserved for one reviewer for a limited time. That time ran out, so the item went
        back to the queue and your review of it cannot be saved or submitted as it is. Claim the
        item again to carry on where you were.
      </p>
      {error !== undefined && error !== null && (
        <Alert tone="error" role="alert">
          Could not claim the item: {errorMessage(error)}
        </Alert>
      )}
    </Dialog>
  );
}
