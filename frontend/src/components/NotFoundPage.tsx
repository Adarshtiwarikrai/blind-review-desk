import { Link } from 'react-router-dom';

import { buttonClassName } from './Button';
import { EmptyState } from './EmptyState';
import { PageHeading } from './PageHeading';
import styles from './NotFoundPage.module.css';
import { usePageTitle } from './usePageTitle';

export function NotFoundPage() {
  usePageTitle('Page not found');

  return (
    <div className={styles.page}>
      <PageHeading>Page not found</PageHeading>
      <EmptyState
        title="There is nothing at this address"
        description="The link may be out of date, or the page may have moved."
        action={
          <Link className={buttonClassName('primary')} to="/projects">
            Go to projects
          </Link>
        }
      />
    </div>
  );
}
