import { createLogger } from '@oxy.so/core/logger';
import { feedService } from '@/services/feedService';

const logger = createLogger('FederatedFollow');

/**
 * Bridge only an accepted follow from this control. Other mounted headers,
 * previews and the initial hydration all see the same SDK store update.
 */
export function federatedFollowBridge(isFederated?: boolean, actorUri?: string) {
  if (!isFederated || !actorUri) return undefined;
  return (following: boolean) => {
    const operation = following
      ? feedService.followFederatedActor(actorUri)
      : feedService.unfollowFederatedActor(actorUri);
    operation.catch((error: unknown) => {
      logger.warn('Failed to bridge follow state to the external network', {
        actorUri,
        following,
        error,
      });
    });
  };
}
