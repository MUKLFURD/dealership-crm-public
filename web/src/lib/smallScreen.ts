import { useSyncExternalStore } from 'react';

/** Phones. The same width as the "Phones" part of styles.css. */
const query = window.matchMedia('(max-width: 760px)');
const subscribe = (changed: () => void) => { query.addEventListener('change', changed); return () => query.removeEventListener('change', changed); };

export const isSmallScreen = () => query.matches;
/** True on a phone; follows turning the phone or resizing the window. */
export const useSmallScreen = () => useSyncExternalStore(subscribe, isSmallScreen);

/** A ref for the open tab: on a phone the tabs are one line that scrolls sideways, so bring it into view. */
export const tabInView = (tab: HTMLElement | null) => { if (tab && isSmallScreen()) tab.scrollIntoView({ inline: 'center', block: 'nearest' }); };
