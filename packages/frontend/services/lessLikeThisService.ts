import { createLogger } from '@oxy.so/core/logger';
import { authenticatedClient } from '@/utils/api';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';

const logger = createLogger('LessLikeThisService');

/**
 * "Show less like this": the reader saying it about one recommended post. It
 * shapes their own recommendations and nobody else's.
 */
class LessLikeThisService {
  /** Whether this deployment offers it. */
  async availability(): Promise<boolean> {
    const res = await authenticatedClient.get<{ enabled: boolean }>(
      '/posts/less-like-this/availability',
    );
    return res.data.enabled === true;
  }

  /** Resolves `false` when it was not kept, or the account changed meanwhile. */
  say(postId: string, viewerId: string | undefined): Promise<boolean> {
    return this.write(viewerId, (signal) =>
      authenticatedClient.post(`/posts/${postId}/less-like-this`, undefined, { signal }),
    );
  }

  takeBack(postId: string, viewerId: string | undefined): Promise<boolean> {
    return this.write(viewerId, (signal) =>
      authenticatedClient.delete(`/posts/${postId}/less-like-this`, { signal }),
    );
  }

  /** One write on the account that asked for it, never on one switched to. */
  private async write(
    viewerId: string | undefined,
    send: (signal: AbortSignal) => Promise<unknown>,
  ): Promise<boolean> {
    const controller = new AbortController();
    const cancelIfViewerChanged = () => {
      if (!viewerId || currentAccountId() !== viewerId) controller.abort();
    };
    const stopWatching = subscribeAccount(cancelIfViewerChanged);
    try {
      cancelIfViewerChanged();
      if (controller.signal.aborted) return false;
      await send(controller.signal);
      return !controller.signal.aborted;
    } catch (error) {
      logger.warn('Failed to write "show less like this"', { error });
      return false;
    } finally {
      stopWatching();
    }
  }
}

export const lessLikeThisService = new LessLikeThisService();
