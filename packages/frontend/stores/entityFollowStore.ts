import {
  EntityFollowStore$$shared as store,
  EntityFollowStore$fetchStatus,
  EntityFollowStore$reset,
  EntityFollowStore$setStatus,
  EntityFollowStore$toggleFollow,
} from '@/Sources/MentionFollows/EntityFollowStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { entityFollowService, type EntityFollowType } from '@/services/entityFollowService';
import { logger } from '@oxy.so/core/logger';

interface EntityFollowState {
  following: Record<string, boolean>; // key: "type:id"
  loading: Record<string, boolean>;

  fetchStatus: (entityType: EntityFollowType, entityId: string) => Promise<void>;
  toggleFollow: (entityType: EntityFollowType, entityId: string) => Promise<void>;
  setStatus: (entityType: EntityFollowType, entityId: string, isFollowing: boolean) => void;
  reset: () => void;
}

/*
 * Whether the viewer follows a hashtag or a list, for TS: a facade over
 * `Sources/MentionFollows/EntityFollowStore.bloom`'s `EntityFollowStore.shared`, the store `.bloom`
 * readers and Android read directly. Its rules (one read per entity, an optimistic toggle put back
 * on failure, a reset that drops the previous viewer's answers) live there; this file gives it the
 * app's client and logger.
 */

store.readStatus = (entityType, entityId) => entityFollowService.getStatus(entityType, entityId);
store.follow = (entityType, entityId) => entityFollowService.follow(entityType, entityId);
store.unfollow = (entityType, entityId) => entityFollowService.unfollow(entityType, entityId);
store.failed = (message, error, entityType, entityId) => {
  logger.warn(message, { error, entityType, entityId });
};

const actions = {
  fetchStatus: (entityType: EntityFollowType, entityId: string) =>
    EntityFollowStore$fetchStatus(store, entityType, entityId),
  toggleFollow: (entityType: EntityFollowType, entityId: string) =>
    EntityFollowStore$toggleFollow(store, entityType, entityId),
  setStatus: (entityType: EntityFollowType, entityId: string, isFollowing: boolean) =>
    EntityFollowStore$setStatus(store, entityType, entityId, isFollowing),
  reset: () => EntityFollowStore$reset(store),
};

export const useEntityFollowStore = observableStore<typeof store, EntityFollowState>(
  store,
  ['following', 'loading'],
  () => ({ following: store.following, loading: store.loading, ...actions }),
);
