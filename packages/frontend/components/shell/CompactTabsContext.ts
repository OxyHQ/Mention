import { createContext } from 'react';

/** Whether the shell supplies tabs when compact. Bloom decides when the drawer replaces the sidebar. */
export const CompactTabsContext = createContext(false);
