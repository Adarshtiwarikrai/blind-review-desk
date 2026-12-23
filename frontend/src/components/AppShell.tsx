import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';

import styles from './AppShell.module.css';
import { PAGE_HEADING_ATTRIBUTE } from './PageHeading';

interface NavigationItem {
  to: string;
  label: string;
}

interface AppShellProps {
  navigation: NavigationItem[];
  /** Shown at the end of the header: who is signed in and how to sign out. */
  account: ReactNode;
}

/**
 * The frame around every signed-in page: skip link, banner with the main navigation, and the
 * `main` landmark that holds the routed page.
 *
 * A client-side navigation does not move focus by itself, so after each path change focus is
 * placed on the heading of the new page (or on `main` while that page is still loading). A
 * screen reader then announces the new page and Tab continues from its content.
 */
export function AppShell({ navigation, account }: AppShellProps) {
  const { pathname } = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    const main = mainRef.current;
    if (!main) return;
    const headings = main.querySelectorAll<HTMLElement>(`[${PAGE_HEADING_ATTRIBUTE}]`);
    (headings[headings.length - 1] ?? main).focus();
  }, [pathname]);

  function skipToMain(event: MouseEvent<HTMLAnchorElement>) {
    // Handled here so the router does not treat "#main" as a navigation.
    event.preventDefault();
    mainRef.current?.focus();
  }

  return (
    <div className={styles.shell}>
      <a className={styles.skipLink} href="#main" onClick={skipToMain}>
        Skip to main content
      </a>
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link className={styles.brand} to="/">
            kappa-desk
          </Link>
          <nav className={styles.nav} aria-label="Main">
            <ul className={styles.navList}>
              {navigation.map((item) => (
                <li key={item.to}>
                  <NavLink className={styles.navLink} to={item.to}>
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className={styles.account}>{account}</div>
        </div>
      </header>
      <main className={styles.main} id="main" ref={mainRef} tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
