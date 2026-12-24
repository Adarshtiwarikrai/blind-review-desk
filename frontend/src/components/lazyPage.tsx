import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  type ComponentType,
  type MutableRefObject,
} from 'react';

import { LoadingState } from './LoadingState';
import { PAGE_HEADING_ATTRIBUTE } from './PageHeading';

function Pending({ label, shown }: { label: string; shown: MutableRefObject<boolean> }) {
  useEffect(() => {
    shown.current = true;
  }, [shown]);
  return <LoadingState label={label} />;
}

/**
 * `AppShell` focuses the heading of a page when the route changes, but a page that had to be
 * fetched has no heading yet at that moment. Once it is there, focus moves on to it, unless the
 * user has gone somewhere else in the meantime.
 */
function FocusPageHeading({ waited }: { waited: MutableRefObject<boolean> }) {
  const markerRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!waited.current) return;
    const main = markerRef.current?.closest('main');
    const active = document.activeElement;
    const elsewhere =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== main &&
      !active.hasAttribute(PAGE_HEADING_ATTRIBUTE);
    if (!main || elsewhere) return;
    const headings = main.querySelectorAll<HTMLElement>(`[${PAGE_HEADING_ATTRIBUTE}]`);
    headings[headings.length - 1]?.focus();
  }, [waited]);
  return <span ref={markerRef} hidden />;
}

/**
 * A page that is fetched when its route is first opened, so its code is not part of the first
 * load. The shell stays on screen with a loading state meanwhile.
 */
export function lazyPage(load: () => Promise<{ default: ComponentType }>, label: string) {
  const Page = lazy(load);
  return function LazyPage() {
    const waited = useRef(false);
    return (
      <Suspense fallback={<Pending label={label} shown={waited} />}>
        <Page />
        <FocusPageHeading waited={waited} />
      </Suspense>
    );
  };
}
