import { useEffect, useRef, useState } from 'react';

import type { SaveState } from './draftSaver';
import styles from './SaveStatus.module.css';

const TEXT: Record<SaveState, string> = {
  saved: 'Saved',
  saving: 'Saving…',
  offline: 'Offline, will retry',
  invalid: 'Not saved',
  stopped: 'Not saved',
};

const ANNOUNCEMENT = {
  offline:
    'Offline. Your draft is kept in this browser and will be saved when the connection is back.',
  recovered: 'Back online. Draft saved.',
};

/**
 * Where the draft is. The visible text changes with every edit, so it is not a live region;
 * a screen reader is told only what it needs to hear: that saving stopped working, and that it
 * works again.
 */
export function SaveStatus({ state }: { state: SaveState }) {
  const [announcement, setAnnouncement] = useState('');
  const wasOffline = useRef(false);

  useEffect(() => {
    if (state === 'offline') {
      wasOffline.current = true;
      setAnnouncement(ANNOUNCEMENT.offline);
    } else if (state === 'saved' && wasOffline.current) {
      wasOffline.current = false;
      setAnnouncement(ANNOUNCEMENT.recovered);
    }
  }, [state]);

  return (
    <>
      <p className={styles.status} data-state={state}>
        <span className="visually-hidden">Draft: </span>
        {TEXT[state]}
      </p>
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
    </>
  );
}
