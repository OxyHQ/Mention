import { deviceFlag } from './deviceFlag';

const hidden = deviceFlag('bloom.kv:mention.shell:tabsHidden');
export const restoreHomeFeedTabs = hidden.restore;

export function useHomeFeedTabsOpen() {
  return !hidden.useValue();
}

export function toggleHomeFeedTabs() {
  hidden.set(!hidden.current());
}
