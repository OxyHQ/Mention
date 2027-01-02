import { deviceFlag, useDeviceFlag } from './deviceFlag';

const hidden = deviceFlag('bloom.kv:mention.shell:tabsHidden');
export const restoreHomeFeedTabs = hidden.restore;

export function useHomeFeedTabsOpen() {
  return !useDeviceFlag(hidden);
}

export function toggleHomeFeedTabs() {
  hidden.set(!hidden.current());
}
