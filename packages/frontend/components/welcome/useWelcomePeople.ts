import { useCallback, useState } from 'react';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth, useFollow } from '@oxy.so/services/ui/client';
import { toast } from '@oxy.so/bloom/toast';
import { useTranslation } from 'react-i18next';
import type { ProfileData } from '@/lib/recommendations';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { starterPacksService, type StarterPackSummary } from '@/services/starterPacksService';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';

const FOLLOW_LIMIT = 200; // Oxy's POST /users/follow/bulk limit.

function offeredPacks(items: StarterPackSummary[], viewer?: string) {
  return items
    .flatMap((pack) => {
      const id = pack.id || pack._id;
      const ids = [
        ...new Set(pack.memberOxyUserIds?.filter((member) => member && member !== viewer)),
      ];
      return id && ids.length ? [{ ...pack, id, ids }] : [];
    })
    .slice(0, 3);
}

/** One selection shared by packs and single rows. Profile chips on the previous
 * step are immediate, so those ids never need a second follow in the batch. */
export function useWelcomePeople(active: boolean, preview: boolean) {
  const { t } = useTranslation();
  const { user, oxyServices } = useAuth();
  const viewer = user?.id;
  const client = useQueryClient();
  const { setFollowStatusForUser } = useFollow();
  const [draft, setDraft] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<ProfileData[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const packsKey = viewerQueryKeys.feedInterstitial(viewer, 'suggested-starter-packs');
  const packs = useQuery({
    queryKey: packsKey,
    queryFn: () => starterPacksService.list({ excludeUsed: true }),
    enabled: active,
    retry: false,
    staleTime: 5 * 60_000,
    select: (page) => offeredPacks(page.items ?? [], viewer),
  });

  const followed = new Set([...confirmed, ...chosen]);
  const selected = new Set([...followed, ...draft]);
  function toggle(ids: string[]) {
    const available = ids.filter((id) => id && id !== viewer && !followed.has(id));
    setDraft((prev) =>
      available.every((id) => prev.includes(id))
        ? prev.filter((id) => !available.includes(id))
        : [...new Set([...prev, ...available])],
    );
  }

  function chooseProfile(id: string, enabled: boolean) {
    setChosen((ids) => (enabled ? [...ids, id] : ids.filter((item) => item !== id)));
    setDraft((ids) => ids.filter((item) => item !== id));
  }

  // Preserve selected chips while replacing the oldest unselected suggestions.
  const suggest = useCallback(
    (fresh: ProfileData[]) => {
      setProfiles((prior) => {
        const next = new Map(prior.map((p) => [p.id, p]));
        for (const profile of fresh) {
          if (!profile.id || profile.id === viewer || !profileName(profile)) continue;
          next.set(profile.id, profile);
        }
        for (const id of next.keys()) {
          if (next.size <= 12) break;
          if (!chosen.includes(id)) next.delete(id);
        }
        return Array.from(next.values());
      });
    },
    [chosen, viewer],
  );

  async function apply(stillHere: () => boolean) {
    if (preview || !draft.length || !stillHere()) return;
    const accepted = new Set(followed);
    try {
      if (!onlineManager.isOnline()) throw new Error('Offline');
      for (let start = 0; start < draft.length; start += FOLLOW_LIMIT) {
        const batch = draft.slice(start, start + FOLLOW_LIMIT);
        const { results } = await oxyServices.follows.followMany(batch);
        if (!stillHere()) return;
        for (const { userId, success } of results) {
          if (success && batch.includes(userId)) {
            accepted.add(userId);
            setFollowStatusForUser(userId, true);
          }
        }
      }
    } catch {
      // Preserve any earlier, accepted batches. A refused follow never traps the reader.
    }
    if (!stillHere()) return;
    const saved = draft.filter((id) => accepted.has(id));
    if (saved.length !== draft.length) toast.error(t('search.external.followFailed'));
    if (!saved.length) return;
    setConfirmed((previous) => [...previous, ...saved]);
    setDraft((previous) => previous.filter((id) => !accepted.has(id)));
    notifyFeedRankingChanged(viewer);
    for (const pack of packs.data ?? []) {
      if (!pack.ids.some((id) => saved.includes(id)) || !pack.ids.every((id) => accepted.has(id)))
        continue;
      // Best effort: recording use affects suggestions but doesn't gate navigation.
      void starterPacksService.use(pack.id).then(
        () => {
          if (!stillHere()) return;
          client.setQueryData<Awaited<ReturnType<typeof starterPacksService.list>>>(
            packsKey,
            (page) =>
              page && {
                ...page,
                items: page.items.filter((item) => (item.id || item._id) !== pack.id),
              },
          );
        },
        () => undefined,
      );
    }
  }

  return {
    packs,
    followed,
    selected,
    draft,
    toggle,
    apply,
    profiles,
    chosen,
    chooseProfile,
    suggest,
  };
}

export type WelcomePeopleState = ReturnType<typeof useWelcomePeople>;

export function profileName(profile: ProfileData) {
  return profile.name?.displayName?.trim() || profile.username?.trim() || '';
}
