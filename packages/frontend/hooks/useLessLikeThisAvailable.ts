import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { createLogger } from '@oxy.so/core/logger';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { lessLikeThisService } from '@/services/lessLikeThisService';

const logger = createLogger('LessLikeThis');

/** It changes with a deploy. */
const AVAILABILITY_STALE_TIME_MS = 10 * 60_000;

/**
 * Whether "show less like this" is offered to this viewer. Asked only where it
 * could be (`wanted`), so a menu that would never show it costs no request.
 */
export function useLessLikeThisAvailable(wanted: boolean): boolean {
  const { user, canUsePrivateApi } = useAuth();
  const viewerId = user?.id;
  const enabled = wanted && Boolean(viewerId) && canUsePrivateApi;

  const { data } = useQuery<boolean>({
    queryKey: viewerQueryKeys.lessLikeThisAvailability(viewerId),
    queryFn: async () => {
      try {
        return await lessLikeThisService.availability();
      } catch (error: unknown) {
        // Unreachable and switched off mean the same to a reader: not offered.
        logger.warn('Availability check failed', { error });
        return false;
      }
    },
    enabled,
    staleTime: AVAILABILITY_STALE_TIME_MS,
  });

  return enabled && data === true;
}
