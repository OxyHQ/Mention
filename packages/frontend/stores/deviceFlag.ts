import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { webLocalStorage } from '@oxy.so/bloom/theme';
import { Storage } from '@/utils/storage';

// A boolean preference with the same browser and native representation across
// releases. Native preloads before first render, web reads on first subscribe.
export function deviceFlag(
  key: string,
  decode: (record: unknown) => boolean = (value) => value === true,
  encode: (value: boolean) => unknown = (value) => value,
) {
  const listeners = new Set<() => void>();
  let value: boolean | undefined;
  let memoryOnly = false;

  function fromBrowser() {
    const raw = webLocalStorage?.getItem(key);
    if (typeof raw === 'string' && raw.length > 0) {
      try {
        return decode(JSON.parse(raw));
      } catch {
        /* Ignore an interrupted write. */
      }
    }
    return false;
  }

  function current() {
    return value ?? fromBrowser();
  }

  function publish(next: boolean) {
    value = next;
    for (const notify of listeners) notify();
  }

  async function restore() {
    if (Platform.OS === 'web') return;
    const record = await Storage.get<unknown>(key);
    if (value === undefined) publish(decode(record));
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
    } catch {
      // Storage access can be revoked while another window is open.
      return;
    }
    memoryOnly = false;
    publish(fromBrowser());
  }

  function subscribe(notify: () => void) {
    if (!listeners.size && webLocalStorage) {
      value = current();
      window.addEventListener('storage', onStorage);
    }
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
      if (!listeners.size && webLocalStorage) {
        window.removeEventListener('storage', onStorage);
        if (!memoryOnly) value = undefined;
      }
    };
  }

  function set(next: boolean) {
    const record = encode(next);
    if (Platform.OS === 'web') {
      // Keep this choice through remounts even if the write did not stick.
      const raw = JSON.stringify(record);
      webLocalStorage?.setItem(key, raw);
      memoryOnly = webLocalStorage?.getItem(key) !== raw;
    } else {
      void Storage.set(key, record);
    }
    publish(next);
  }

  return { subscribe, set, current, restore };
}

export function useDeviceFlag(flag: ReturnType<typeof deviceFlag>) {
  return useSyncExternalStore(flag.subscribe, flag.current, flag.current);
}
