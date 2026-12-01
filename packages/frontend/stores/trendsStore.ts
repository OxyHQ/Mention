import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Trend } from '@/interfaces/Trend';
import { trendsPage } from '@/lib/trendsAPI.bloom';
import {
  TrendsStore$$shared as store,
  TrendsStore$fetchTrends,
  TrendsStore$hideTrend,
  TrendsStore$refreshAfterUpdate,
  TrendsStore$resetViewerState,
  TrendsStore$resyncAfterReconnect,
  TrendsStore$setReaderLanguages,
  TrendsStore$startPolling,
  TrendsStore$stopPolling,
} from '@/lib/trendsStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { api } from '@/utils/api';

/**
 * The app's trends, for TS: a facade over `lib/trendsStore.bloom`'s `TrendsStore.shared`, the one
 * store the `.bloom` surfaces (the rail's TrendsWidget, the feed's interstitial) read directly. Its
 * rules (the poll's leases, the viewer epoch, out-of-order reads, a silent unchanged read changing
 * nothing) live there; this file keeps zustand's API for the TS readers until they move.
 */

interface TrendsState {
  trends: Trend[];
  summary: string;
  isLoading: boolean;
  hasFetched: boolean;
  error: string | null;
  hiddenTrendIds: string[];
  readerLanguages: string[];
  setReaderLanguages: (languages: readonly string[]) => void;
  fetchTrends: (opts?: { silent?: boolean }) => Promise<void>;
  refreshAfterUpdate: () => void;
  resyncAfterReconnect: () => void;
  startPolling: () => number;
  stopPolling: (subscriptionId: number) => void;
  hideTrend: (id: string) => void;
  resetViewerState: () => void;
}

// v1 persisted hide choices globally; a reset removes the unowned value so a second account does
// not inherit it.
const LEGACY_STORAGE_KEY = 'trends-hidden';

// On TS the list is read with the app's client (its interceptors; tests mock `api.get`) and mapped
// by the same `.bloom` mapping as everywhere else.
store.reader = async (languages) => {
  const response = await api.get<unknown>('/trending', {
    limit: 10,
    ...(languages.length > 0 ? { lang: languages.join(',') } : {}),
  });
  return trendsPage(response.data as never);
};

const actions = {
  setReaderLanguages: (languages: readonly string[]) =>
    TrendsStore$setReaderLanguages(store, languages),
  fetchTrends: (opts?: { silent?: boolean }) => TrendsStore$fetchTrends(store, !!opts?.silent),
  refreshAfterUpdate: () => TrendsStore$refreshAfterUpdate(store),
  resyncAfterReconnect: () => TrendsStore$resyncAfterReconnect(store),
  startPolling: () => TrendsStore$startPolling(store),
  stopPolling: (subscriptionId: number) => TrendsStore$stopPolling(store, subscriptionId),
  hideTrend: (id: string) => TrendsStore$hideTrend(store, id),
  resetViewerState: () => {
    TrendsStore$resetViewerState(store);
    void AsyncStorage.removeItem(LEGACY_STORAGE_KEY).catch(() => {});
  },
};

export const useTrendsStore = observableStore<typeof store, TrendsState>(
  store,
  ['trends', 'summary', 'isLoading', 'hasFetched', 'error', 'hiddenTrendIds', 'readerLanguages'],
  () => ({
    trends: store.trends as Trend[],
    summary: store.summary,
    isLoading: store.isLoading,
    hasFetched: store.hasFetched,
    error: store.error ?? null,
    hiddenTrendIds: store.hiddenTrendIds as string[],
    readerLanguages: store.readerLanguages as string[],
    ...actions,
  }),
);
