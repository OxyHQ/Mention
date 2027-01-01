import type { UpdateWatchPositionRequest, WatchHistorySettings } from '@mention/shared-types/watch';
import type { QueryClient } from '@tanstack/react-query';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient } from '@/utils/api';

export type WatchSpot = UpdateWatchPositionRequest | null;

/** The local spot is newer than a hydrated post. Null means the reader removed it.
 * A clear also covers posts which had never been mounted on this device. */
export function savedWatchSpot(client: QueryClient, viewerId: string, postId: string) {
  const spot = client.getQueryData<WatchSpot>(viewerQueryKeys.watchPosition(viewerId, postId));
  if (spot === undefined && client.getQueryData(viewerQueryKeys.watchHistoryCleared(viewerId)))
    return null;
  return spot;
}

export function watchHistorySettings(viewerId: string | undefined) {
  return {
    queryKey: viewerQueryKeys.watchHistorySettings(viewerId),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const { data } = await authenticatedClient.get<WatchHistorySettings>(
        '/watch/history/settings',
        {
          signal,
          retry: false,
        },
      );
      return data;
    },
    staleTime: 60_000,
    retry: false,
  };
}

/** A confirmation, SDK preflight or response can outlive the account it was opened for. */
export async function withWatchAccount<T>(
  viewerId: string,
  run: (signal: AbortSignal) => Promise<T>,
  lifetime?: AbortSignal,
) {
  if (lifetime?.aborted || currentAccountId() !== viewerId) return;
  const controller = new AbortController();
  const abort = () => controller.abort();
  lifetime?.addEventListener('abort', abort);
  const stop = subscribeAccount(() => {
    if (currentAccountId() !== viewerId) controller.abort();
  });
  try {
    const result = await run(controller.signal);
    if (!controller.signal.aborted) return result;
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    lifetime?.removeEventListener('abort', abort);
    stop();
  }
}
