import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type {
  UpdateWatchPositionRequest,
  UpdateWatchPositionResponse,
  WatchHistorySettings,
} from '@mention/shared-types/watch';
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { createLogger } from '@oxy.so/core/logger';
import { authenticatedClient } from '@/utils/api';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { WatchMedia } from './watchMedia';
import { resumePoint } from './resumePoint';
import { savedWatchSpot, watchHistorySettings, withWatchAccount } from './watchHistory';

const logger = createLogger('WatchHistory');
const REPORT_MS = 10_000;
const MAX_SECONDS = 86_400;
type Target = NonNullable<WatchMedia['history']>;
export type WatchProgressCallback = (
  position: number,
  duration: number,
  playing: boolean,
  ended: boolean,
) => void;

/** Only the active reader may issue a write, including a final report on unmount. */
export async function saveWatchPosition(
  viewerId: string,
  postId: string,
  body: UpdateWatchPositionRequest,
) {
  try {
    return (
      (await withWatchAccount(viewerId, async (signal) => {
        const response = await authenticatedClient.put<UpdateWatchPositionResponse>(
          `/watch/history/${encodeURIComponent(postId)}`,
          body,
          { signal, retry: false },
        );
        return response.data.recorded;
      })) ?? false
    );
  } catch (error) {
    logger.warn('Unable to save playback position', { error });
    return false;
  }
}

/** Track one decoder by elapsed wall time. Seek, pause and speed changes never schedule timers. */
export function watchReporter(
  mediaIndex: number,
  send: (position: UpdateWatchPositionRequest) => void,
) {
  let latest: UpdateWatchPositionRequest | undefined;
  let sentPosition: number | undefined;
  let lastReport: number | undefined;
  const flush = () => {
    if (!latest || latest.position === sentPosition) return;
    lastReport = Date.now();
    sentPosition = latest.position;
    send(latest);
  };
  const update: WatchProgressCallback = (time, length, playing, ended) => {
    if (!playing && !ended) {
      flush();
      return;
    }
    const duration =
      Number.isFinite(length) && length > 0 && length <= MAX_SECONDS ? length : undefined;
    const position = ended && duration ? duration : time;
    if (!Number.isFinite(position) || position <= 0 || position > MAX_SECONDS) return;
    latest = { position, mediaIndex, ...(duration ? { duration } : {}) };
    const now = Date.now();
    lastReport ??= now;
    if (ended || now - lastReport >= REPORT_MS) flush();
  };
  const discard = () => {
    latest = undefined;
    sentPosition = undefined;
    lastReport = undefined;
  };
  return { update, flush, discard };
}

/** One reporter follows the player through fullscreen and the dock. Trailers have no target. */
export function useWatchProgress(target: Target | undefined) {
  const { user, canUsePrivateApi } = useAuth();
  const { viewerId, postId, mediaIndex } = target ?? {};
  const enabled = !!(canUsePrivateApi && viewerId && viewerId === user?.id && postId);
  const client = useQueryClient();
  // Read the most recent local spot once. Reporting it back must never seek a live decoder.
  const [resume] = useState(() => {
    if (!target || !enabled) return;
    const spot = savedWatchSpot(client, target.viewerId, target.postId);
    if (spot === null) return;
    if (spot)
      return spot.mediaIndex === target.mediaIndex
        ? resumePoint(spot.position, spot.duration ?? target.duration)
        : undefined;
    return resumePoint(target.resume, target.duration);
  });
  const settings = useQuery({
    ...watchHistorySettings(viewerId),
    enabled,
  });
  const allowed = enabled && settings.isSuccess && settings.data.paused === false;
  const active = useRef<ReturnType<typeof watchReporter> | null>(null);
  useEffect(() => {
    if (!allowed || !viewerId || !postId || mediaIndex === undefined) return;
    const positionKey = viewerQueryKeys.watchPosition(viewerId, postId);
    const settingsKey = viewerQueryKeys.watchHistorySettings(viewerId);
    const reporter = watchReporter(mediaIndex, (body) => {
      if (
        currentAccountId() !== viewerId ||
        client.getQueryData<WatchHistorySettings>(settingsKey)?.paused !== false
      )
        return;
      // A last report may arrive inside the server's five-second throttle. A return
      // to this video in the same session should still start at the point we left.
      client.setQueryData(positionKey, body);
      void saveWatchPosition(viewerId, postId, body);
    });
    active.current = reporter;
    // Deleting the active video must also forget an unsent sample. A later
    // unmount or background event would otherwise recreate it immediately.
    const positionHash = hashKey(positionKey);
    const clearHash = hashKey(viewerQueryKeys.watchHistoryCleared(viewerId));
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') return;
      if (
        event.query.queryHash === clearHash ||
        (event.query.queryHash === positionHash && event.query.state.data === null)
      )
        reporter.discard();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') reporter.flush();
    });
    const page = typeof window === 'undefined' ? undefined : window;
    page?.addEventListener?.('pagehide', reporter.flush);
    return () => {
      active.current = null;
      unsubscribe();
      page?.removeEventListener?.('pagehide', reporter.flush);
      sub.remove();
      reporter.flush();
    };
  }, [allowed, viewerId, postId, mediaIndex, client]);
  const report = useCallback<WatchProgressCallback>((position, duration, playing, ended) => {
    active.current?.update(position, duration, playing, ended);
  }, []);
  // The preference controls new recordings. Already saved positions stay
  // available at decoder setup, even if the settings request is still pending.
  return { report, resume: enabled ? resume : undefined };
}
