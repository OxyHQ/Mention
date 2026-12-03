import { useCallback, useRef } from 'react';
import { type ProfileScroll, useProfileScroll } from './useProfileScroll';
import type { ProfileTab } from '../types';

export interface ProfileChromeOptions {
  profileId?: string;
  currentTab: ProfileTab;
  currentLaneId?: string;
}
export interface ProfileChrome extends ProfileScroll {
  scrollToTabs: () => void;
  registerTabsJump: (jump: () => void) => () => void;
}

/** Profile pagination/restoration stays product-owned; Bloom owns header geometry. */
export function useProfileChrome(options: ProfileChromeOptions): ProfileChrome {
  const scroll = useProfileScroll(options);
  const tabsJump = useRef<(() => void) | null>(null);
  const registerTabsJump = useCallback((jump: () => void) => {
    tabsJump.current = jump;
    return () => {
      if (tabsJump.current === jump) tabsJump.current = null;
    };
  }, []);
  const scrollToTabs = useCallback(() => tabsJump.current?.(), []);
  return { ...scroll, scrollToTabs, registerTabsJump };
}
