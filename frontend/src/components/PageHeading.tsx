import { forwardRef, type ReactNode } from 'react';

import styles from './PageHeading.module.css';

/** Marks the heading that `AppShell` focuses after a route change. */
export const PAGE_HEADING_ATTRIBUTE = 'data-page-heading';

interface PageHeadingProps {
  /** 1 for a top-level page, 2 for a page nested in a layout that already has an `h1`. */
  level?: 1 | 2;
  children: ReactNode;
  /** One line under the heading that says what the page is for. */
  description?: ReactNode;
  /** Primary actions of the page, shown beside the heading. */
  actions?: ReactNode;
}

/** The ref points at the heading element, so a page can move focus back to it. */
export const PageHeading = forwardRef<HTMLHeadingElement, PageHeadingProps>(function PageHeading(
  { level = 1, children, description, actions },
  ref,
) {
  const Tag = level === 1 ? 'h1' : 'h2';

  return (
    <div className={styles.wrapper}>
      <div className={styles.text}>
        <Tag
          ref={ref}
          className={level === 1 ? styles.h1 : styles.h2}
          tabIndex={-1}
          {...{ [PAGE_HEADING_ATTRIBUTE]: '' }}
        >
          {children}
        </Tag>
        {description !== undefined && <p className={styles.description}>{description}</p>}
      </div>
      {actions !== undefined && <div className={styles.actions}>{actions}</div>}
    </div>
  );
});
