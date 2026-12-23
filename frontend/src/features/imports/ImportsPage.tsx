import { PageHeading } from '../../components/PageHeading';
import { OwnerOnly } from '../projects/OwnerOnly';
import { useProjectContext } from '../projects/ProjectLayout';
import { ImportForm } from './ImportForm';
import { ImportHistory } from './ImportHistory';
import styles from './ImportsPage.module.css';

export function ImportsPage() {
  const project = useProjectContext();

  return (
    <section className={styles.page}>
      <PageHeading
        level={2}
        description="Upload the prompt/response pairs to review as a JSONL file: one JSON object per line."
      >
        Import items
      </PageHeading>
      <OwnerOnly>
        <ImportForm projectId={project.id} archived={project.status === 'archived'} />
        <ImportHistory projectId={project.id} />
      </OwnerOnly>
    </section>
  );
}
