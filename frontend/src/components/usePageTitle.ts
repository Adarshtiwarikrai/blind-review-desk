import { useEffect } from 'react';

const APP_NAME = 'kappa-desk';

/** Set the document title for the current page, for example "Projects · kappa-desk". */
export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ${APP_NAME}`;
  }, [title]);
}
