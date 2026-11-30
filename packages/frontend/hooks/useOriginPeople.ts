import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  PostEngagementListKind,
  PostOriginPeopleResponse,
  PostOriginPerson,
} from '@mention/shared-types';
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
  people: PostOriginPerson[];
  status: OriginPeopleStatus;
  /** The origin lists more people than are read. */
  truncated: boolean;
  /** The next page, when there is one and none is on its way. */
  loadMore: () => void;
  retry: () => Promise<void>;
}

interface State {
  people: PostOriginPerson[];
  status: OriginPeopleStatus;
  truncated: boolean;
}

const INITIAL: State = { people: [], status: 'idle', truncated: false };

/**
 * The people an imported post's own network lists as having liked or reposted it,
 * a page at a time, once `enabled`: the list Mention holds comes first, so this is
 * asked only when that one is complete. A page that adds nobody (everyone on it
 * was already listed) is followed by the next at once; the server bounds how many
 * pages a list has. One list per mount: every caller keys its list by post and
 * kind.
 */
export function useOriginPeople(
  postId: string,
  kind: PostEngagementListKind,
  enabled: boolean,
): OriginPeople {
  const [state, setState] = useState<State>(INITIAL);
  // An answer that lands after the list closed is dropped.
  const mounted = useRef(true);
  // The cursor of the page not yet shown, and whether one is on its way.
  const cursor = useRef<string | undefined>(undefined);
  const busy = useRef(false);
  const started = useRef(false);
  const status = useRef<OriginPeopleStatus>('idle');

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
      const added = page.people.length > 0;
      status.current = page.nextCursor ? (added ? 'more' : 'loading') : 'done';
      const next = status.current;
      setState((previous) => {
        const known = new Set(previous.people.map((person) => person.key));
        return {
          people: [...previous.people, ...page.people.filter((person) => !known.has(person.key))],
          status: next,
          truncated: previous.truncated || page.truncated === true,
        };
      });
      if (next !== 'loading') break;
    }
    busy.current = false;
  }, [postId, kind]);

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
