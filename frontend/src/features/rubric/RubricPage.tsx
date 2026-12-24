import { useEffect, useRef, useState } from 'react';

import { useCriteria } from '../../api/hooks/criteria';
import type { Criterion } from '../../api/types';
import { Alert } from '../../components/Alert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { PageHeading } from '../../components/PageHeading';
import { useToast } from '../../components/Toast';
import { useCurrentUser } from '../auth/CurrentUser';
import { canManage } from '../projects/access';
import { useProjectContext } from '../projects/ProjectLayout';
import { CriterionWordingDialog } from './CriterionWordingDialog';
import { RubricEditor } from './RubricEditor';
import styles from './RubricPage.module.css';
import { RubricView } from './RubricView';

export function RubricPage() {
  const project = useProjectContext();
  const user = useCurrentUser();
  const criteria = useCriteria(project.id);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isDraft = project.status === 'draft';
  const isArchived = project.status === 'archived';
  const manages = canManage(project, user);
  const editable = isDraft && manages;
  // Once published only the wording of a criterion can still be corrected, by an owner.
  const [rewording, setRewording] = useState<Criterion | null>(null);
  const showToast = useToast();

  // Publishing replaces the editor, and the button that had focus, with the read-only view.
  const wasDraft = useRef(isDraft);
  useEffect(() => {
    if (wasDraft.current && !isDraft) headingRef.current?.focus();
    wasDraft.current = isDraft;
  }, [isDraft]);

  return (
    <section className={styles.page}>
      <PageHeading
        ref={headingRef}
        level={2}
        description="The criteria every reviewer scores an item against, in the order they are shown."
      >
        Rubric
      </PageHeading>

      {criteria.isPending ? (
        <LoadingState label="Loading rubric…" />
      ) : criteria.isError ? (
        <ErrorState
          title="Could not load the rubric"
          error={criteria.error}
          onRetry={() => void criteria.refetch()}
          retrying={criteria.isFetching}
        />
      ) : editable ? (
        <RubricEditor projectId={project.id} projectName={project.name} criteria={criteria.data} />
      ) : (
        <>
          <Alert tone="info">
            {isDraft
              ? 'Only owners of this project can edit the rubric.'
              : isArchived
                ? 'This project is archived. Its rubric can no longer be changed.'
                : manages
                  ? 'The rubric was frozen when the project was published. Scales, keys and weights can no longer be changed; the wording of a criterion still can.'
                  : 'The rubric was frozen when the project was published. It can no longer be changed.'}
          </Alert>
          <RubricView
            criteria={criteria.data}
            onEditWording={!isDraft && !isArchived && manages ? setRewording : undefined}
          />
          <CriterionWordingDialog
            projectId={project.id}
            criterion={rewording}
            onClose={() => setRewording(null)}
            onSaved={(saved, changed) => {
              setRewording(null);
              showToast({
                tone: 'success',
                message: changed
                  ? `Wording of “${saved.title}” saved.`
                  : 'Nothing to save: the wording was not changed.',
              });
            }}
          />
        </>
      )}
    </section>
  );
}
