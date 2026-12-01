import { useSyncExternalStore } from 'react';
import type { Observable } from '@oxy.so/bloom-language/core';

/**
 * A zustand-shaped TS facade over a `.bloom` store: an `@Observable final class` with a
 * `static let shared`, which is the one source on the web (React and the DOM) and Android.
 *
 * TS code keeps the API it had (`useStore(selector)`, `useStore.getState()`, `.setState`,
 * `.subscribe`) while the `.bloom` files read the class directly; when the last TS reader is gone
 * the facade goes. `snapshot` builds the TS view of the model (its fields, `none` as `null`, and its
 * actions, made once); it is rebuilt only after one of `fields` changes, so a selector that returns
 * a field keeps its reference across draws.
 */
export interface ObservableStoreHook<S> {
  (): S;
  <T>(select: (state: S) => T): T;
  getState(): S;
  /** Writes fields (tests seed state this way). */
  setState(partial: Partial<S>): void;
  subscribe(listener: (state: S) => void): () => void;
}

export function observableStore<M extends Observable, S extends object>(
  model: M,
  fields: readonly (keyof M & keyof S & string)[],
  snapshot: () => S,
): ObservableStoreHook<S> {
  let cached: S | undefined;
  // First listener of every field: the snapshot is stale before any reader is told.
  model.$subscribe(fields, () => {
    cached = undefined;
  });
  const getState = (): S => {
    cached ??= snapshot();
    return cached;
  };
  const subscribe = (listener: () => void) => model.$subscribe(fields, listener);

  // biome-ignore lint/correctness/noComponentHookFactories: made once per store at module load, as zustand's `create` makes its hook.
  function useStore<T>(select?: (state: S) => T): S | T {
    const read = () => (select ? select(getState()) : getState());
    return useSyncExternalStore(subscribe, read, read);
  }

  return Object.assign(useStore as ObservableStoreHook<S>, {
    getState,
    setState(partial: Partial<S>) {
      for (const field of fields) {
        if (!Object.hasOwn(partial, field)) continue;
        const value = partial[field] as unknown;
        // TS writes `null` where the model holds `none`.
        model.$set(field, (value === null ? undefined : value) as M[typeof field]);
      }
    },
    subscribe(listener: (state: S) => void) {
      return subscribe(() => listener(getState()));
    },
  });
}
