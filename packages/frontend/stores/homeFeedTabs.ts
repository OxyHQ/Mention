import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { webLocalStorage } from '@oxy.so/bloom/theme';
import { Storage } from '@/utils/storage';

// A device preference shared by all Home columns. Keep the web key and boolean
// used by previous releases so an upgrade respects an already folded strip.
const KEY = 'bloom.kv:mention.shell:tabsHidden';
const listeners = new Set<() => void>();
let hidden: boolean | undefined;
let memoryOnly = false;

function isHidden() {
  return hidden ?? webLocalStorage?.getItem(KEY) === 'true';
}

function publish(next: boolean) {
  hidden = next;
  for (const notify of listeners) notify();
}

// Native reads alongside the other startup preferences, before Home mounts.
// On web the first snapshot reads synchronously, even after leaving Home.
export async function restoreHomeFeedTabs() {
  if (Platform.OS !== 'web') publish((await Storage.get<boolean>(KEY)) === true);
}

function onStorage(event: StorageEvent) {
  if (event.key !== KEY && event.key !== null) return;
  try {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
  } catch {
    // The browser can revoke this page's access while another window is open.
    return;
  }
  memoryOnly = false;
  publish(webLocalStorage?.getItem(KEY) === 'true');
}

function subscribe(notify: () => void) {
  if (!listeners.size && webLocalStorage) {
    hidden = isHidden();
    window.addEventListener('storage', onStorage);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size && webLocalStorage) {
      window.removeEventListener('storage', onStorage);
      if (!memoryOnly) hidden = undefined;
    }
  };
}

export function useHomeFeedTabsOpen() {
  return !useSyncExternalStore(subscribe, isHidden, isHidden);
}

export function toggleHomeFeedTabs() {
  const next = !isHidden();
  if (Platform.OS === 'web') {
    // Bloom guards blocked storage and quota errors. Keep the choice for this
    // session if the browser could not save it, even across a Home remount.
    webLocalStorage?.setItem(KEY, String(next));
    memoryOnly = webLocalStorage?.getItem(KEY) !== String(next);
  } else {
    void Storage.set(KEY, next);
  }
  publish(next);
}
