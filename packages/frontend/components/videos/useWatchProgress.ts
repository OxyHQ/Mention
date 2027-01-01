import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type {
  UpdateWatchPositionRequest,
  UpdateWatchPositionResponse,
  WatchHistorySettings,
} from '@mention/shared-types/watch';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { createLogger } from '@oxy.so/core/logger';
import { authenticatedClient } from '@/utils/api';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { WatchMedia } from './watchMedia';
import { resumePoint } from './resumePoint';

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
  if (currentAccountId() !== viewerId) return false;
  const controller = new AbortController();
  const stop = subscribeAccount(() => {
    if (currentAccountId() !== viewerId) controller.abort();
  });
  try {
    const response = await authenticatedClient.put<UpdateWatchPositionResponse>(
      `/watch/history/${encodeURIComponent(postId)}`,
      body,
      { signal: controller.signal, retry: false },
    );
    return !controller.signal.aborted && response.data.recorded;
  } catch (error) {
    if (!controller.signal.aborted) logger.warn('Unable to save playback position', { error });
    return false;
  } finally {
    stop();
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
  return { update, flush };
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
    const spot = client.getQueryData<UpdateWatchPositionRequest>(
      viewerQueryKeys.watchPosition(target.viewerId, target.postId),
    );
    if (spot)
      return spot.mediaIndex === target.mediaIndex
        ? resumePoint(spot.position, spot.duration ?? target.duration)
        : undefined;
    return resumePoint(target.resume, target.duration);
  });
  const settings = useQuery({
    queryKey: viewerQueryKeys.watchHistorySettings(viewerId),
    queryFn: async ({ signal }) => {
      const { data } = await authenticatedClient.get<WatchHistorySettings>(
        '/watch/history/settings',
        {
          signal,
          retry: false,
        },
      );
      return data;
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
  const allowed = enabled && settings.isSuccess && settings.data.paused === false;
  const active = useRef<ReturnType<typeof watchReporter> | null>(null);
  useEffect(() => {
    if (!allowed || !viewerId || !postId || mediaIndex === undefined) return;
    const reporter = watchReporter(mediaIndex, (body) => {
      if (currentAccountId() !== viewerId) return;
      // A last report may arrive inside the server's five-second throttle. A return
      // to this video in the same session should still start at the point we left.
      client.setQueryData(viewerQueryKeys.watchPosition(viewerId, postId), body);
      void saveWatchPosition(viewerId, postId, body);
    });
    active.current = reporter;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') reporter.flush();
    });
    const page = typeof window === 'undefined' ? undefined : window;
    page?.addEventListener?.('pagehide', reporter.flush);
    return () => {
      active.current = null;
      page?.removeEventListener?.('pagehide', reporter.flush);
      sub.remove();
      if (
        client.getQueryData<WatchHistorySettings>(viewerQueryKeys.watchHistorySettings(viewerId))
          ?.paused === false
      )
        reporter.flush();
    };
  }, [allowed, viewerId, postId, mediaIndex, client]);
  const report = useCallback<WatchProgressCallback>((position, duration, playing, ended) => {
    active.current?.update(position, duration, playing, ended);
  }, []);
  return { report, resume };
}
