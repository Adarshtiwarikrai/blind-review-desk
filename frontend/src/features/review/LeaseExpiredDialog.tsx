import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { errorMessage } from '../../components/ErrorState';

interface LeaseExpiredDialogProps {
  open: boolean;
  /** A claim is on its way. */
  claiming: boolean;
  /** The item was given back from somewhere else (another tab), not taken by the clock. */
  released: boolean;
  /** Why the last attempt to claim again failed. */
  error: unknown;
  onClaimAgain: () => void;
  /** Back to the queue page; the entries stay in this browser. */
  onLeave: () => void;
  /** Esc or the close button: stay on the page and decide later. */
  onClose: () => void;
}

/**
 * Explains an expired lease (or an item given back from another tab) instead of failing
 * silently, and offers the way back: claim the item again. Nothing the reviewer entered is gone, and the dialog says so first.
 */
export function LeaseExpiredDialog({
  open,
  released,
  claiming,
  error,
  onClaimAgain,
  onLeave,
  onClose,
}: LeaseExpiredDialogProps) {
  return (
    <Dialog
      open={open}
      title={released ? 'This item was given back' : 'Your time on this item ran out'}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onLeave}>Back to your queue</Button>
          <Button variant="primary" loading={claiming} onClick={onClaimAgain} data-autofocus>
            {released ? 'Next item' : 'Claim again'}
          </Button>
        </>
      }
    >
      <p>
        <strong>Nothing you entered is lost.</strong> Your scores and notes are still on this page
        and are kept in this browser.
      </p>
      {released ? (
        <p>
          The item was skipped from another tab or device, so it went back to the queue for other
          reviewers and your review of it cannot be saved or submitted. Go on to the next item; what
          you entered here stays visible beside it.
        </p>
      ) : (
        <p>
          An item is reserved for one reviewer for a limited time. That time ran out, so the item
          went back to the queue and your review of it cannot be saved or submitted as it is. Claim
          the item again to carry on where you were.
        </p>
      )}
      {error !== undefined && error !== null && (
        <Alert tone="error" role="alert">
          Could not claim the item: {errorMessage(error)}
        </Alert>
      )}
    </Dialog>
  );
}
