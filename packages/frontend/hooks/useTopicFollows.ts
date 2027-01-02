/**
 * Following a TOPIC, through the user-owned follow graph.
 *
 * Two reads, split by how they scale.
 *
 * `useFollowedTopics` asks ONCE what the viewer already follows, in a paginated
 * sweep, and hands each answer to the SDK's own store as an `initialStatus`.
 * That is the case `useFollowTarget` documents the seed for — "a caller that
 * already knows the status … seeds it rather than making this hook re-ask once
 * per rendered row" — and without it a grid of twenty chips opens with twenty
 * status requests.
 *
 * `useFollowTopic` follows one more, asking for its target id only when it is
 * pressed: following takes a target id and never a URI, and registration is the
 * moment Oxy vouches that a thing exists.
 *
 * Neither caches follow STATUS. React Query holds the seed; the SDK's store owns status from the moment it is seeded, which is what
 * keeps one authority for a value that is written and read in the same session.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FollowStatus } from '@oxy.so/contracts';
import { useAuth } from '@oxy.so/services/ui/client';
import { logger } from '@oxy.so/core/logger';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { OXY_TOPIC_KIND, topicFollowUri } from '@/services/followGraph';

/** What one already-followed topic contributes to the grid. */
export interface FollowedTopic {
  targetId: string;
  status: FollowStatus;
}

/**
 * A page is 100 and a person following more topics than this many pages has hit
 * something else. Bounded because a cursor that stops advancing is a hang, and a
 * settings screen is a bad place to discover that.
 */
const MAX_FOLLOW_PAGES = 20;
const FOLLOW_PAGE_SIZE = 100;

export interface FollowedTopicsResult {
  /** Keyed by canonical URI — the identity the graph resolves, not the slug. */
  byUri: Map<string, FollowedTopic>;
  /**
   * Whether the sweep completed. Until it has, a chip cannot tell "not followed"
   * from "not asked yet", and saying the first would offer to follow something
   * already followed.
   */
  isReady: boolean;
  /** The sweep was refused or failed: no chip can be pressed, and the grid says why. */
  isError: boolean;
}

export function useFollowedTopics(): FollowedTopicsResult {
  const { user, oxyServices, canUsePrivateApi } = useAuth();

  const query = useQuery({
    queryKey: viewerQueryKeys.followedTopics(user?.id),
    queryFn: async () => {
      const byUri = new Map<string, FollowedTopic>();
      let cursor: string | undefined;
      for (let page = 0; page < MAX_FOLLOW_PAGES; page += 1) {
        const result = await oxyServices.follows.list({
          kind: OXY_TOPIC_KIND,
          limit: FOLLOW_PAGE_SIZE,
          ...(cursor ? { cursor } : {}),
        });
        for (const record of result.follows) {
          byUri.set(record.target.uri, {
            targetId: record.target.id,
            // Rebuilt from the record rather than re-fetched. `effectiveState`
            // is the server's derivation and the one field a client must not
            // invent, so it is composed the way the server composes it: acting
            // here only when the follow is active AND not switched off here.
            status: {
              relationshipId: record.relationshipId,
              globalState: record.globalState,
              applicationMode: record.applicationMode,
              effectiveState:
                record.globalState === 'active' && record.applicationMode !== 'disabled'
                  ? 'following'
                  : record.globalState === 'requested'
                    ? 'requested'
                    : 'not_following',
              ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
            },
          });
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return byUri;
    },
    // Gated on `canUsePrivateApi`, not `isAuthenticated`: during the session
    // cold boot the second is true well before the first, and a read sent in
    // that window 401s.
    enabled: canUsePrivateApi,
    staleTime: 60 * 1000,
  });

  return { byUri: query.data ?? new Map(), isReady: query.isSuccess, isError: query.isError };
}

/**
 * Follows a topic the sweep did not name.
 *
 * Nothing is asked until the press: a follow takes a target id, and resolving one
 * per chip on mount sent a write for every topic on screen, each refused again on
 * every visit for an account the server refuses. `topics.followTarget` is the
 * person's route to a topic's id; `follows.ensureTarget` is the registry, which
 * only answers applications.
 *
 * The result joins the sweep's map, so from then on the chip is an
 * already-followed one and the SDK's store owns its status.
 */
export function useFollowTopic(slug: string) {
  const { user, oxyServices } = useAuth();
  const queryClient = useQueryClient();
  const viewerId = user?.id;

  return useMutation({
    mutationFn: async () => {
      const target = await oxyServices.topics.followTarget(slug);
      const { status } = await oxyServices.follows.followTarget(target.id);
      // Written here and not in `onSuccess`, which would read a later render's
      // viewer if the account changed while this was in flight.
      queryClient.setQueryData<Map<string, FollowedTopic>>(
        viewerQueryKeys.followedTopics(viewerId),
        (byUri) => new Map(byUri).set(topicFollowUri(slug), { targetId: target.id, status }),
      );
    },
    onError: (error) => logger.error('Failed to follow a topic', error, { slug }),
  });
}
