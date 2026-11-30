import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PostEngagementListKind,
  PostOriginPeopleResponse,
  PostOriginPerson,
  PostUser,
} from '@mention/shared-types';
import { handleKey } from '@mention/shared-types/handle';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { logger } from '@oxy.so/core/logger';
import { feedService } from '@/services/feedService';

/**
 * Where the read of the origin's list stands:
 *  - `idle`: not started; `loading`: a page is on its way;
 *  - `more`: another page can be asked for; `done`: there is no more;
 *  - `not-exposed`: the network does not publish this list;
 *  - `unavailable`: a page could not be read; {@link OriginPeople.retry} asks again.
 */
export type OriginPeopleStatus =
  | 'idle'
  | 'loading'
  | 'more'
  | 'done'
  | 'not-exposed'
  | 'unavailable';

export interface OriginPeople {
  /** Whoever the origin adds to the list: nobody already in it, nobody twice. */
  people: PostOriginPerson[];
  status: OriginPeopleStatus;
  /** The origin lists more people than are read. */
  truncated: boolean;
  /** Somebody the origin lists is not shown to this reader. */
  partial: boolean;
  /** The next page, when there is one and none is on its way. */
  loadMore: () => void;
  retry: () => Promise<void>;
}

type State = Pick<OriginPeople, 'people' | 'status' | 'truncated' | 'partial'>;

const INITIAL: State = { people: [], status: 'idle', truncated: false, partial: false };

/** The names one person can be recognised by in a list. */
function namesOf(handle: string | null | undefined, userId: string | undefined): string[] {
  return [...(handle ? [`@${handleKey(handle)}`] : []), ...(userId ? [`id:${userId}`] : [])];
}

/**
 * The people an imported post's own network lists as having liked or reposted it,
 * a page at a time, once `enabled`: the list Mention holds (`listed`) comes first,
 * so this is asked only when that one is complete. A page that adds nobody to what
 * is shown (it is empty, or everyone on it is already listed) is followed by the
 * next at once, since a list that did not grow never reaches its end again; the
 * server bounds how many pages a list has. One list per mount: every caller keys
 * its list by post and kind.
 */
export function useOriginPeople(
  postId: string,
  kind: PostEngagementListKind,
  enabled: boolean,
  listed: readonly PostUser[],
): OriginPeople {
  const [state, setState] = useState<State>(INITIAL);
  // An answer that lands after the list closed is dropped.
  const mounted = useRef(true);
  // The cursor of the page not yet shown, and whether one is on its way.
  const cursor = useRef<string | undefined>(undefined);
  const busy = useRef(false);
  const started = useRef(false);
  const status = useRef<OriginPeopleStatus>('idle');
  // Everybody already drawn, by every name they have.
  const shown = useRef(new Set<string>());

  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const settle = (next: OriginPeopleStatus) => {
      status.current = next;
      setState((previous) => ({ ...previous, status: next }));
    };
    settle('loading');
    for (;;) {
      let page: PostOriginPeopleResponse;
      try {
        page = await feedService.getPostOriginPeople(postId, kind, cursor.current);
      } catch (error) {
        if (!mounted.current) return;
        logger.warn('Could not read a list from its origin', { error });
        settle('unavailable');
        break;
      }
      if (!mounted.current) return;
      if (page.status !== 'ok') {
        settle(page.status === 'none' ? 'done' : page.status);
        break;
      }
      cursor.current = page.nextCursor;
      for (const user of listed) {
        for (const name of namesOf(getNormalizedUserHandle(user), user.id)) shown.current.add(name);
      }
      const added = page.people.filter((person) => {
        const names = [`key:${person.key}`, ...namesOf(person.handle, person.user?.id)];
        if (names.some((name) => shown.current.has(name))) return false;
        for (const name of names) shown.current.add(name);
        return true;
      });
      status.current = page.nextCursor ? (added.length > 0 ? 'more' : 'loading') : 'done';
      const next = status.current;
      setState((previous) => ({
        people: [...previous.people, ...added],
        status: next,
        truncated: previous.truncated || page.truncated === true,
        partial: previous.partial || page.partial === true,
      }));
      if (next !== 'loading') break;
    }
    busy.current = false;
  }, [postId, kind, listed]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    void load();
  }, [enabled, load]);

  const loadMore = useCallback(() => {
    if (status.current === 'more') void load();
  }, [load]);

  const retry = useCallback(async () => {
    if (status.current === 'unavailable') await load();
  }, [load]);

  return { ...state, loadMore, retry };
}
