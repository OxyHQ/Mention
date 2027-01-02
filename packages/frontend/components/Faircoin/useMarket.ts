import type {
  FaircoinHistoryRange,
  FaircoinHistoryResponse,
  FaircoinMarket,
  FaircoinMarketResponse,
} from '@mention/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { queryClient } from '@/lib/queryClient';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { publicRealtimeService } from '@/services/publicRealtimeService';
import { publicClient } from '@/utils/api';

const prefix = publicQueryKeys.faircoin();
const priceKey = publicQueryKeys.faircoinMarket();
const staleTime = 60_000;
let version: string | undefined;
let readers = 0;
let release: (() => void) | undefined;

// The wire message is an invalidation, never a price. The API accepts its
// timestamp so a fresh read cannot hit the previous minute's edge entry.
function refreshMarket(at?: string) {
  if (at) {
    const stamp = Date.parse(at);
    if (!Number.isFinite(stamp) || (version && stamp <= Date.parse(version))) return;
    version = at;
  }
  void queryClient.invalidateQueries({ queryKey: prefix });
}

function observeMarket() {
  if (++readers === 1) release = publicRealtimeService.watchMarket(refreshMarket);
  return () => {
    if (--readers === 0) {
      release?.();
      release = undefined;
    }
  };
}

function marketVersion() {
  return version ? { at: version } : {};
}

// The widget, ticker and detail use the same public cache. A notification
// racing the initial fetch must not leave the page one update behind.
async function readMarket(signal: AbortSignal): Promise<FaircoinMarket> {
  const requested = version;
  const { data } = await publicClient.get<FaircoinMarketResponse>('/faircoin/market', {
    signal,
    params: marketVersion(),
  });
  const next = data.market;
  if (
    !Number.isFinite(next?.price?.USD) ||
    next.price.USD <= 0 ||
    !Number.isFinite(Date.parse(next.updatedAt))
  ) {
    throw new Error('Invalid market snapshot');
  }
  if (
    !signal.aborted &&
    requested !== version &&
    version &&
    Date.parse(next.updatedAt) < Date.parse(version)
  ) {
    return readMarket(signal);
  }
  const held = queryClient.getQueryData<FaircoinMarket>(priceKey);
  return held && Date.parse(held.updatedAt) > Date.parse(next.updatedAt) ? held : next;
}

export function useMarket(active = true) {
  useEffect(() => (active ? observeMarket() : undefined), [active]);
  return useQuery({
    queryKey: priceKey,
    queryFn: ({ signal }) => readMarket(signal),
    staleTime,
    enabled: active,
    retry: 1,
  });
}

export function usePriceHistory(range: FaircoinHistoryRange, active: boolean) {
  return useQuery({
    queryKey: publicQueryKeys.faircoinHistory(range),
    queryFn: async ({ signal }) => {
      const { data } = await publicClient.get<FaircoinHistoryResponse>('/faircoin/market/history', {
        signal,
        params: { range, ...marketVersion() },
      });
      if (data.history?.range !== range || !Array.isArray(data.history.points))
        throw new Error('Invalid market history');
      return data.history;
    },
    enabled: active,
    staleTime,
    retry: 1,
  });
}
