import { authenticatedClient, publicClient } from '@/utils/api';
import { storySession } from './storySession';

// The query and the Oxy session can each end the request. A check after await
// also catches transports which ignore abort, including a switch A → B → A.
export async function readStory<T>(
  viewer: string | null,
  signal: AbortSignal,
  path: string,
  cursor?: string,
) {
  if (signal.aborted) throw new Error('Story read cancelled');
  const session = storySession(viewer);
  if (!session) throw new Error('Story reader changed');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  session.signal.addEventListener('abort', abort);
  try {
    const client = viewer === null ? publicClient : authenticatedClient;
    const { data } = await client.get<T>(path, {
      signal: controller.signal,
      ...(cursor ? { params: { cursor } } : {}),
    });
    if (controller.signal.aborted) throw new Error('Story read cancelled');
    return data;
  } finally {
    signal.removeEventListener('abort', abort);
    session.signal.removeEventListener('abort', abort);
    session.onClosed();
  }
}
