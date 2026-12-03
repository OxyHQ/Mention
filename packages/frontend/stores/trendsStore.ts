import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '@/utils/api';
import type { Trend } from '@/interfaces/Trend';

/**
 * Realtime normally delivers new batches. Poll less often while connected
 * so a broadcast missed by a still-open socket is eventually recovered too.
 */
const POLL_INTERVAL_MS = 300_000; // 5 minutes
const CONNECTED_POLL_EVERY = 3; // 15 minutes

interface TrendApiItem {
  // The wire carries a per-batch `_id`; it is deliberately not read. See
  // `trendIdentity` for why a row id is the wrong identity for a trend.
  name: string;
  type?: Trend['type'];
  description?: string;
  score?: number;
  volume?: number;
  momentum?: number;
  rank?: number;
  calculatedAt?: string;
  updatedAt?: string;
  /** Recent `volume` history, oldest first. Absent when the server has too little. */
  series?: unknown;
  /** Human label. Absent on rows written before trends were labelled. */
  displayName?: string;
  category?: Trend['category'];
  /** ISO onset of the current run. Absent on rows that predate onset tracking. */
  startedAt?: string;
  /** ISO first appearance this week, across runs. Absent on rows that predate the field. */
  firstSeenAt?: string;
  status?: Trend['status'];
  authorCount?: number;
  actors?: Trend['actors'];
}

/**
 * Accept a wire `series` only if it is genuinely an array of finite numbers.
 *
 * The sparkline turns these straight into SVG coordinates, so one `null` or
 * `NaN` from a malformed response would poison the whole polyline rather than
 * spoiling a single point. Anything unexpected drops the series entirely, which
 * the row already knows how to render: as no chart at all.
 */
function parseSeries(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((point) => typeof point === 'number' && Number.isFinite(point))
    ? (value as number[])
    : undefined;
}

interface TrendsApiResponse {
  trending?: TrendApiItem[];
  summary?: string;
  /**
   * Batch token, at the TOP LEVEL of the response because it identifies the
   * batch rather than any one trend. Stamped onto every mapped trend so a press
   * reported from any surface can carry it back. Absent on older responses.
   */
  recId?: string;
}

interface TrendsStore {
  trends: Trend[];
  summary: string;
  isLoading: boolean;
  hasFetched: boolean;
  hasPollingDemand: boolean;
  error: string | null;
  hiddenTrendIds: string[];
  /**
   * The reader's content languages (ISO 639-1), which select the list server-side.
   *
   * Held in the store rather than passed per call because the poll refetches on
   * its own — a per-call argument would give the first fetch the reader's
   * languages and every refresh after it none.
   */
  readerLanguages: string[];
  /** Set by the identity boundary; refetches when the set actually changes. */
  setReaderLanguages: (languages: readonly string[]) => void;
  fetchTrends: (opts?: { silent?: boolean }) => Promise<void>;
  setRealtimeConnected: (connected: boolean) => void;
  refreshAfterUpdate: () => void;
  resyncAfterReconnect: () => void;
  startPolling: () => number;
  stopPolling: (subscriptionId: number) => void;
  hideTrend: (id: string) => void;
  resetViewerState: () => void;
}

/**
 * The identity of a TREND, not of the row that happened to carry it.
 *
 * The server inserts a fresh `Trending` document for every name in every batch,
 * so its `_id` changes each time the job runs even when the trend is the same
 * one. Using that as the client-side id made three separate things wrong:
 *
 *  - It is the React list key. A new key every batch UNMOUNTS each row and
 *    mounts a replacement, so the sparkline's whole SVG subtree was thrown away
 *    and rebuilt on every update. That repaint hides a frozen memo — a chart
 *    that never re-derived its geometry would still show the new shape, because
 *    it was a brand-new chart — which is exactly the failure a "the line moved"
 *    check is supposed to be able to see.
 *  - It is the key `hideTrend` records. Hiding a trend lasted only until the
 *    next batch, after which the same trend came back under a new id.
 *  - It is the first thing `fetchTrends` compares to decide whether anything
 *    changed. Comparing ids that differ by construction made that answer
 *    unconditionally "yes", so none of the careful comparison below it could
 *    ever take effect.
 *
 * `type` is part of the key because a hashtag and a topic can legitimately share
 * a name — the server's own unique index is `{ name, calculatedAt, type }`.
 */
function trendIdentity(type: NonNullable<Trend['type']>, name: string): string {
  return `${type}:${name}`;
}

function momentumToDirection(momentum: number): 'up' | 'down' | 'flat' {
  if (momentum > 0.3) return 'up';
  if (momentum < -0.1) return 'down';
  return 'flat';
}

let pollHandle: ReturnType<typeof setInterval> | null = null;
let realtimeConnected = false;
let viewerEpoch = 0;
// Overlapping reads for one viewer/language can finish out of order. Preserve
// the newest successful request without discarding an older success merely
// because a later request started and then failed.
let nextRequestId = 0;
let lastSuccessfulRequestId = 0;
let lastFailedRequestId = 0;
let lastVisibleErrorRequestId = 0;
let visibleRequestId: number | null = null;
const LEGACY_STORAGE_KEY = 'trends-hidden';
// Lease IDs keep delayed cleanup from an old identity from touching a new
// viewer's subscriber count after resetViewerState().
const pollSubscriptions = new Set<number>();
const inFlightRequests = new Set<symbol>();
let nextPollSubscriptionId = 1;

export const useTrendsStore = create<TrendsStore>()((set, get) => ({
  trends: [],
  readerLanguages: [],
  summary: '',
  isLoading: false,
  hasFetched: false,
  hasPollingDemand: false,
  error: null,
  hiddenTrendIds: [],

  setReaderLanguages: (languages: readonly string[]) => {
    // Deduped, in the reader's order of preference: the Translate action reads
    // the first entry as the reader's primary language. Not sorted or
    // normalized here — `GET /trending` reduces, sorts and caps the tags itself
    // for its shared cache key, the one authority for that rule.
    const next = [...new Set(languages.map((tag) => tag.trim()).filter(Boolean))];
    if (next.join(',') === get().readerLanguages.join(',')) return;
    const needsRefresh = pollSubscriptions.size > 0 || inFlightRequests.size > 0;
    set({ readerLanguages: next });
    // A visible list or an in-flight read was ordered for the previous reader.
    // Otherwise the next subscription reads the new language on demand.
    if (needsRefresh) void get().fetchTrends({ silent: !get().isLoading });
  },

  fetchTrends: async (opts?: { silent?: boolean }) => {
    const operationEpoch = viewerEpoch;
    const languages = get().readerLanguages;
    const requestId = ++nextRequestId;
    const request = Symbol();
    inFlightRequests.add(request);
    const silent = !!opts?.silent;
    if (!silent) {
      visibleRequestId = requestId;
      set({ isLoading: true, error: null });
    }
    const settleVisible = () => {
      if (operationEpoch !== viewerEpoch || visibleRequestId !== requestId) return false;
      visibleRequestId = null;
      return true;
    };
    try {
      const response = await api.get<TrendsApiResponse>('/trending', {
        limit: 10,
        ...(languages.length > 0 ? { lang: languages.join(',') } : {}),
      });
      if (
        operationEpoch !== viewerEpoch ||
        languages !== get().readerLanguages ||
        requestId < lastSuccessfulRequestId
      )
        return;
      const items: TrendApiItem[] = response.data.trending || [];
      const recId = response.data.recId;
      const next = items.map((item) => {
        const series = parseSeries(item.series);
        const type = item.type || 'hashtag';
        return {
          id: trendIdentity(type, item.name),
          type,
          text: item.name,
          // Resolved ONCE, here, so every surface renders a label and none
          // needs its own fallback — the way a raw slug reaches a reader is
          // one renderer forgetting to write the same `||` as the others.
          displayName: item.displayName?.trim() || item.name,
          ...(item.category ? { category: item.category } : {}),
          ...(item.startedAt ? { startedAt: item.startedAt } : {}),
          ...(item.firstSeenAt ? { firstSeenAt: item.firstSeenAt } : {}),
          ...(item.status ? { status: item.status } : {}),
          ...(typeof item.authorCount === 'number' ? { authorCount: item.authorCount } : {}),
          ...(item.actors?.length ? { actors: item.actors } : {}),
          hashtag: item.type === 'hashtag' ? `#${item.name}` : item.name,
          description: item.description || '',
          score: item.score || 0,
          volume: item.volume || 0,
          momentum: item.momentum || 0,
          rank: item.rank || 0,
          created_at: item.calculatedAt || item.updatedAt || '',
          direction: momentumToDirection(item.momentum || 0),
          ...(recId ? { recId } : {}),
          ...(series ? { series } : {}),
        };
      }) as Trend[];

      const { trends: prev, summary: prevSummary } = get();
      let changed = prev.length !== next.length;
      if (!changed) {
        for (let i = 0; i < next.length; i++) {
          const a = prev[i];
          const b = next[i];
          // `recId` counts as a change even when the trends themselves are
          // identical: a rotated batch whose content happens to match would
          // otherwise keep the old token in state, and every press reported
          // afterwards would be labelled `stale` for no reason.
          // The series is compared explicitly rather than left to `recId`:
          // the token is absent whenever a cache entry predates it, and a
          // sparkline that silently kept yesterday's shape would be the
          // quiet version of the invented geometry this chart replaced.
          // Actors are small JSON responses with nested names and federation
          // data; compare their contents rather than fresh array references.
          if (
            !a ||
            !b ||
            a.id !== b.id ||
            a.type !== b.type ||
            a.text !== b.text ||
            a.hashtag !== b.hashtag ||
            a.score !== b.score ||
            a.displayName !== b.displayName ||
            a.description !== b.description ||
            a.volume !== b.volume ||
            a.momentum !== b.momentum ||
            a.rank !== b.rank ||
            a.created_at !== b.created_at ||
            a.category !== b.category ||
            a.startedAt !== b.startedAt ||
            a.firstSeenAt !== b.firstSeenAt ||
            a.authorCount !== b.authorCount ||
            a.status !== b.status ||
            a.direction !== b.direction ||
            a.recId !== b.recId ||
            a.series?.join() !== b.series?.join() ||
            JSON.stringify(a.actors) !== JSON.stringify(b.actors)
          ) {
            changed = true;
            break;
          }
        }
      }

      const nextSummary = response.data.summary || '';

      lastSuccessfulRequestId = requestId;
      const clearError = get().error !== null && requestId > lastVisibleErrorRequestId;
      // A later successful silent read supersedes the visible read too: the
      // visible response can no longer commit, so it must not hold a spinner
      // open indefinitely if its network request stalls.
      if (visibleRequestId !== null && visibleRequestId <= requestId) visibleRequestId = null;
      const isLoading = visibleRequestId !== null;

      if (changed || prevSummary !== nextSummary) {
        set({
          trends: next,
          summary: nextSummary,
          isLoading,
          hasFetched: true,
          ...(clearError ? { error: null } : {}),
        });
      } else if (get().isLoading !== isLoading || !get().hasFetched || clearError) {
        set({ isLoading, hasFetched: true, ...(clearError ? { error: null } : {}) });
      }
    } catch (error: unknown) {
      if (
        operationEpoch !== viewerEpoch ||
        languages !== get().readerLanguages ||
        requestId < lastSuccessfulRequestId ||
        requestId < lastVisibleErrorRequestId
      )
        return;
      lastFailedRequestId = Math.max(lastFailedRequestId, requestId);
      const message = error instanceof Error ? error.message : 'Failed to fetch trends';
      if (!silent && settleVisible()) {
        lastVisibleErrorRequestId = requestId;
        set({ error: message, isLoading: false });
      }
    } finally {
      inFlightRequests.delete(request);
      if (settleVisible() && get().isLoading) set({ isLoading: false });
    }
  },

  setRealtimeConnected: (connected) => {
    realtimeConnected = connected;
  },

  refreshAfterUpdate: () => {
    if (pollSubscriptions.size > 0) void get().fetchTrends({ silent: true });
  },

  /**
   * Re-sync after the socket reconnects, because a client that was asleep or
   * disconnected missed every `trends:updated` broadcast in between.
   *
   * This refetches the WHOLE list, which is the only reason the volume series
   * cannot silently develop gaps: `fetchTrends` replaces `trends` outright, so
   * a client that slept through six batches gets the current twelve points
   * rather than a line with six missing samples. There is no delta or append
   * path in this feature at all — the absence of one is the guarantee.
   *
   * Without any observers, the next subscription reads the current batch.
   */
  resyncAfterReconnect: () => {
    if (pollSubscriptions.size > 0) void get().fetchTrends({ silent: true });
  },

  startPolling: () => {
    const subscriptionId = nextPollSubscriptionId;
    nextPollSubscriptionId += 1;
    pollSubscriptions.add(subscriptionId);
    if (pollHandle !== null) return subscriptionId;
    let ticks = 0;
    pollHandle = setInterval(() => {
      ticks += 1;
      if (
        !realtimeConnected ||
        !get().hasFetched ||
        lastFailedRequestId > lastSuccessfulRequestId ||
        ticks % CONNECTED_POLL_EVERY === 0
      ) {
        void get().fetchTrends({ silent: true });
      }
    }, POLL_INTERVAL_MS);
    // Non-Node runtimes (RN/web) return a numeric handle with no unref — the
    // optional chain no-ops there; on Node it keeps the loop from staying alive.
    pollHandle.unref?.();
    set({ hasPollingDemand: true });
    void get().fetchTrends({ silent: get().hasFetched });
    return subscriptionId;
  },

  stopPolling: (subscriptionId) => {
    pollSubscriptions.delete(subscriptionId);
    if (pollSubscriptions.size > 0 || pollHandle === null) return;
    clearInterval(pollHandle);
    pollHandle = null;
    set({ hasPollingDemand: false });
  },

  hideTrend: (id: string) => {
    if (!id) return;
    const { hiddenTrendIds } = get();
    if (hiddenTrendIds.includes(id)) return;
    set({ hiddenTrendIds: [...hiddenTrendIds, id] });
  },

  resetViewerState: () => {
    viewerEpoch += 1;
    visibleRequestId = null;
    pollSubscriptions.clear();
    inFlightRequests.clear();
    if (pollHandle !== null) {
      clearInterval(pollHandle);
      pollHandle = null;
    }
    set({
      trends: [],
      summary: '',
      isLoading: false,
      hasFetched: false,
      hasPollingDemand: false,
      error: null,
      hiddenTrendIds: [],
    });
    // v1 persisted hide choices globally. Remove the unowned value instead
    // of letting a second account inherit it.
    void AsyncStorage.removeItem(LEGACY_STORAGE_KEY).catch(() => {});
  },
}));
