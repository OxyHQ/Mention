import { KeyedQueryObserver, queryCache } from '@oxy.so/bloom-data';
import { MutationObserver, QueryObserver } from '@tanstack/react-query';

import { queryClient } from '../queryClient';

/**
 * The app's react-query client and Bloom Data's query cache are one cache
 * (`connectQueryClient` in `lib/queryClient.ts`): a `.bloom` `@Query` reads
 * through `KeyedQueryObserver` on `queryCache`, a TS `useQuery` through
 * `QueryObserver` on `queryClient`. Batch 5's `.bloom` queries rely on it.
 */

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  queryClient.clear();
});

function bloomQuery<T>(key: unknown[], fetch: () => Promise<T>) {
  const observer = new KeyedQueryObserver<T>({ key, fetch, staleTime: 0 });
  stops.push(observer.subscribe(() => {}));
  observer.sync();
  return observer;
}

function tsQuery<T>(key: unknown[], queryFn: () => Promise<T>) {
  const observer = new QueryObserver<T>(queryClient, { queryKey: key, queryFn, staleTime: 0 });
  const out: { data?: T } = {};
  stops.push(
    observer.subscribe((result) => {
      out.data = result.data;
    }),
  );
  return out;
}

describe('queryClient and Bloom Data share one cache', () => {
  it('a TS invalidateQueries reads a .bloom @Query again', async () => {
    let answer = 1;
    const fetch = jest.fn(async () => answer);
    const bloom = bloomQuery(['bridge', 'saved', 'viewer-1'], fetch);
    await flush();
    expect(bloom.view().value).toBe(1);
    answer = 2;
    await queryClient.invalidateQueries({ queryKey: ['bridge', 'saved'] });
    expect(bloom.view().value).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('a .bloom mutation (optimistic edit, then invalidate) updates a TS useQuery', async () => {
    let answer = { liked: false };
    const ts = tsQuery(['bridge', 'post', 7], async () => answer);
    await flush();
    expect(ts.data).toEqual({ liked: false });
    // What a `.bloom` `Mutation(optimistic:, onSettled:)` runs on `QueryCache.shared`.
    queryCache.optimistic(() => queryCache.set(['bridge', 'post', 7], { liked: true }));
    await flush();
    expect(ts.data).toEqual({ liked: true });
    answer = { liked: true };
    queryCache.invalidate({ key: ['bridge', 'post'] });
    await flush();
    expect(ts.data).toEqual({ liked: true });
  });

  it('a TS useQuery and a .bloom @Query of one key read it once', async () => {
    const fetch = jest.fn(async () => 'one');
    const ts = tsQuery(['bridge', 'me'], fetch);
    const bloom = bloomQuery(['bridge', 'me'], fetch);
    await flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ts.data).toBe('one');
    expect(bloom.view().value).toBe('one');
  });

  it("a TS mutation's cancelQueries and optimistic setQueryData reach a .bloom @Query", async () => {
    const bloom = bloomQuery(['bridge', 'labelers'], async () => ['a']);
    await flush();
    const mutation = new MutationObserver(queryClient, {
      mutationFn: async () => {
        throw new Error('rejected');
      },
      onMutate: async () => {
        await queryClient.cancelQueries({ queryKey: ['bridge', 'labelers'] });
        const previous = queryClient.getQueryData<string[]>(['bridge', 'labelers']);
        queryClient.setQueryData(['bridge', 'labelers'], [...(previous ?? []), 'b']);
        expect(bloom.view().value).toEqual(['a', 'b']);
        return { previous };
      },
      onError: (_error, _input, context) => {
        queryClient.setQueryData(['bridge', 'labelers'], context?.previous);
      },
    });
    await mutation.mutate(undefined).catch(() => {});
    expect(bloom.view().value).toEqual(['a']);
  });
});
