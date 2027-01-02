import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@oxy.so/bloom/toast';
import { normalizeApiError } from '@/utils/apiError';
import {
  onlineManager,
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { FollowStatus } from '@oxy.so/contracts';
import {
  resolveFollowPrimaryAction,
  useAuth,
  useSeedFollowTargets,
} from '@oxy.so/services/ui/client';
import { currentAccountId } from '@/lib/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { updateCachedViewerSettings, viewerSettingsQuery } from '@/lib/viewerSettings';
import { OXY_TOPIC_KIND, topicFollowUri } from '@/services/followGraph';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';
import { authenticatedClient } from '@/utils/api';

/** This choice describes the viewer's graph. It has no public Oxy target. */
export const FRIENDS_AND_FAMILY = 'friends-and-family';

function isTopicRefusal(error: unknown) {
  const { status = 0 } = normalizeApiError(error);
  return status >= 400 && status < 500 && status !== 429 && status !== 408;
}

interface FollowedTopic {
  targetId: string;
  status: FollowStatus;
}
type Follows = Map<string, FollowedTopic>;
type Change = { slug: string; enabled: boolean; epoch: number };
const TOPIC_PREFIX = topicFollowUri('');
const NONE: FollowStatus = {
  globalState: 'none',
  applicationMode: 'inherit',
  effectiveState: 'not_following',
};

function topicSlug(uri: string) {
  if (!uri.startsWith(TOPIC_PREFIX)) return;
  try {
    return decodeURIComponent(uri.slice(TOPIC_PREFIX.length));
  } catch {
    return;
  }
}

/**
 * One bounded list for the grid. Only an explicit choice needs a target, and
 * only Oxy's public topics API may resolve it for an ordinary account.
 * Pending changes are shared by Settings and Welcome and scoped to the viewer.
 */
export function useTopicFollows(preview = false) {
  const { user, oxyServices, canUsePrivateApi } = useAuth();
  const { t } = useTranslation();
  const viewer = user?.id;
  const connected = Boolean(viewer && canUsePrivateApi && !preview);
  const [local, setLocal] = useState<string[]>([]);
  const client = useQueryClient();
  const seed = useSeedFollowTargets();
  const key = viewerQueryKeys.followedTopics(viewer);
  const settings = useQuery({ ...viewerSettingsQuery(viewer), enabled: connected });
  const follows = useQuery({
    queryKey: key,
    enabled: connected,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const rows: Follows = new Map();
      const epoch = oxyServices.http.getSessionEpoch();
      const current = () =>
        !signal.aborted &&
        currentAccountId() === viewer &&
        oxyServices.http.getSessionEpoch() === epoch;
      let cursor: string | undefined;
      for (let page = 0; page < 20; page++) {
        if (!current()) throw new Error('Session changed');
        const result = await oxyServices.follows.list({
          kind: OXY_TOPIC_KIND,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        if (!current()) throw new Error('Session changed');
        for (const {
          target,
          relationshipId,
          globalState,
          applicationMode,
          effectiveState,
          expiresAt,
        } of result.follows) {
          const slug = topicSlug(target.uri);
          if (!slug || slug === FRIENDS_AND_FAMILY) continue;
          rows.set(slug, {
            targetId: target.id,
            status: {
              relationshipId,
              globalState,
              applicationMode,
              effectiveState,
              ...(expiresAt ? { expiresAt } : {}),
            },
          });
        }
        cursor = result.nextCursor;
        if (!cursor) return rows;
      }
      // A truncated sweep can't safely distinguish a missing follow from an unread one.
      throw new Error('Incomplete topic follow list');
    },
  });

  const mutationKey = viewerQueryKeys.toggleTopic(viewer);
  const pending = useMutationState<Change>({
    filters: { mutationKey, status: 'pending' },
    select: (m) => m.state.variables as Change,
  });
  const change = useMutation({
    mutationKey,
    networkMode: 'always',
    retry: false,
    onError: (error, { epoch }) => {
      if (currentAccountId() !== viewer || oxyServices.http.getSessionEpoch() !== epoch) return;
      if (!isTopicRefusal(error)) toast(t('common.error'), { type: 'error' });
    },
    mutationFn: async ({ slug, enabled, epoch }: Change) => {
      const current = () =>
        connected && currentAccountId() === viewer && oxyServices.http.getSessionEpoch() === epoch;
      if (!current()) return;
      if (!onlineManager.isOnline()) throw new Error('Offline');

      if (slug !== FRIENDS_AND_FAMILY) {
        const held = client.getQueryData<Follows>(key)?.get(slug);
        const before = held?.status ?? NONE;
        const action = resolveFollowPrimaryAction({
          isFollowing: before.globalState !== 'none',
          applicationMode: before.applicationMode,
        });
        // A stale press must never reverse a newer, already-settled edit.
        if ((action !== 'unfollow') !== enabled) return;
        const targetId = held?.targetId ?? (await oxyServices.topics.followTarget(slug)).id;
        if (!current()) return;
        let status: FollowStatus;
        if (action === 'follow') {
          status = (await oxyServices.follows.followTarget(targetId)).status;
        } else {
          if (!before.relationshipId) throw new Error('Missing topic relationship');
          if (action === 'enable-here') {
            await oxyServices.follows.restoreInheritance(before.relationshipId);
            status = {
              ...before,
              applicationMode: 'inherit',
              effectiveState: before.globalState === 'active' ? 'following' : 'requested',
            };
          } else {
            await oxyServices.follows.unfollowTarget(before.relationshipId);
            status = NONE;
          }
        }
        if (!current()) return;
        seed({ [targetId]: status });
        client.setQueryData<Follows>(key, (rows) => new Map(rows).set(slug, { targetId, status }));
      }

      // The ranking input is account-local. A refused ranking edit must never
      // undo a global follow that Oxy already accepted.
      await authenticatedClient.put('/profile/settings/interests', { slug, enabled });
      if (!current()) return;
      updateCachedViewerSettings(client, viewer, (settings) => {
        const tags = (settings.interests?.tags ?? []).filter((tag) => tag !== slug);
        return { ...settings, interests: { tags: enabled ? [...tags, slug] : tags } };
      });
      notifyFeedRankingChanged(viewer);
    },
  });

  const selected = new Set(preview ? local : []);
  const disabledHere = new Set<string>();
  if (connected) {
    if (settings.data?.interests?.tags?.includes(FRIENDS_AND_FAMILY))
      selected.add(FRIENDS_AND_FAMILY);
    for (const [slug, { status }] of follows.data ?? []) {
      if (status.globalState === 'none') continue;
      if (status.applicationMode === 'disabled') disabledHere.add(slug);
      else selected.add(slug);
    }
    for (const { slug, enabled } of pending) {
      if (enabled) selected.add(slug);
      else selected.delete(slug);
    }
  }
  const ready = (slug: string) =>
    preview ||
    (connected &&
      (slug === FRIENDS_AND_FAMILY
        ? settings.isSuccess && !settings.isFetching
        : follows.isSuccess && !follows.isFetching) &&
      !pending.some((p) => p.slug === slug));
  const toggle = (slug: string) => {
    if (!ready(slug)) return;
    if (preview) {
      setLocal((list) => (list.includes(slug) ? list.filter((s) => s !== slug) : [...list, slug]));
      return;
    }
    if (
      client.isMutating({
        mutationKey,
        predicate: (m) => (m.state.variables as Change).slug === slug,
      })
    )
      return;
    change.mutate({
      slug,
      enabled: !selected.has(slug),
      epoch: oxyServices.http.getSessionEpoch(),
    });
  };

  return {
    viewer,
    selected,
    disabledHere,
    preview,
    connected,
    ready,
    toggle,
    saving: connected && pending.length > 0,
    loadError: connected && (follows.isError || settings.isError),
    retry() {
      if (connected && follows.isError) void follows.refetch();
      if (connected && settings.isError) void settings.refetch();
    },
    saveError:
      connected &&
      change.isError &&
      change.variables.epoch === oxyServices.http.getSessionEpoch() &&
      isTopicRefusal(change.error),
  };
}

export type TopicChoices = ReturnType<typeof useTopicFollows>;
