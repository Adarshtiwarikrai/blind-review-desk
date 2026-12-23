import { useId, useState } from 'react';

import { usePublishProject } from '../../api/hooks/projects';
import { Button } from '../../components/Button';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useToast } from '../../components/Toast';
import styles from './PublishRubric.module.css';

interface PublishRubricProps {
  projectId: number;
  projectName: string;
  /** Number of criteria in the rubric as last saved. */
  savedCount: number;
  hasUnsavedChanges: boolean;
}

/**
 * Publishes the draft project. Publishing uses the rubric as saved on the server and freezes
 * it, so it is only offered when there is a saved criterion and no edit is pending.
 */
export function PublishRubric({
  projectId,
  projectName,
  savedCount,
  hasUnsavedChanges,
}: PublishRubricProps) {
  const reasonId = useId();
  const publish = usePublishProject(projectId);
  const showToast = useToast();
  const [confirming, setConfirming] = useState(false);

  const blockedBecause = hasUnsavedChanges
    ? 'Save your changes before publishing.'
    : savedCount === 0
      ? 'Add and save at least one criterion before publishing.'
      : null;

  function close() {
    setConfirming(false);
    publish.reset();
  }

  function confirm() {
    // Success replaces this component with the read-only rubric, so the confirmation is sent
    // from the promise rather than from a callback tied to the unmounted component.
    publish.mutateAsync().then(
      () => showToast({ tone: 'success', message: `“${projectName}” is published.` }),
      () => undefined, // The failure is shown inside the dialog.
    );
  }

  return (
    <section className={styles.publish} aria-labelledby={`${reasonId}-title`}>
      <div className={styles.text}>
        <h3 className={styles.title} id={`${reasonId}-title`}>
          Publish the project
        </h3>
        <p className={styles.description}>
          Publishing freezes the rubric and lets reviewers start claiming items.
        </p>
        {blockedBecause !== null && (
          <p className={styles.reason} id={reasonId}>
            {blockedBecause}
          </p>
        )}
      </div>
      {/* aria-disabled, not disabled: the button stays reachable so the reason can be read. */}
      <Button
        variant="primary"
        aria-disabled={blockedBecause !== null || undefined}
        aria-describedby={blockedBecause !== null ? reasonId : undefined}
        onClick={() => blockedBecause === null && setConfirming(true)}
      >
        Publish project
      </Button>
      <ConfirmDialog
        open={confirming}
        title={`Publish “${projectName}”?`}
        confirmLabel="Publish project"
        pending={publish.isPending}
        error={publish.error}
        onCancel={close}
        onConfirm={confirm}
      >
        <p>
          The rubric with its {savedCount} {savedCount === 1 ? 'criterion' : 'criteria'} will be
          frozen: criteria can no longer be added, removed, reordered or re-scaled. This cannot be
          undone.
        </p>
      </ConfirmDialog>
    </section>
  );
}
