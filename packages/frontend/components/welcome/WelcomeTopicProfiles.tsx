import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { onlineManager, useMutation, useQuery } from '@tanstack/react-query';
import { useAuth, useFollow } from '@oxy.so/services/ui/client';
import { useTheme } from '@oxy.so/bloom/theme';
import { Chip } from '@oxy.so/bloom/chip';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { toast } from '@oxy.so/bloom/toast';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { deriveExcludeTypes, type ProfileData } from '@/lib/recommendations';
import { getRecommendationFilters } from '@/lib/recommendationFilters';
import { authenticatedClient } from '@/utils/api';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';
import { profileName, type WelcomePeopleState } from './useWelcomePeople';

interface Props {
  preview: boolean;
  people: WelcomePeopleState;
}

function ProfileChip({ profile, people, preview }: Props & { profile: ProfileData }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const { user } = useAuth();
  const { capture } = usePublicationContinuation();
  const { id, username } = profile;
  const name = profileName(profile);
  const chosen = people.chosen.includes(id);
  const { followData, followAllUsers, unfollowAllUsers } = useFollow([id]);
  const change = useMutation({
    mutationKey: [...viewerQueryKeys.all(user?.id), 'welcome-profile', id],
    networkMode: 'always',
    retry: false,
    mutationFn: async () => {
      const current = capture();
      if (!current) return;
      try {
        // Act on the displayed intention. A late status must never turn an
        // explicit Follow into an Unfollow (or vice versa).
        if (!onlineManager.isOnline()) throw new Error('Offline');
        const { results } = chosen ? await unfollowAllUsers() : await followAllUsers();
        if (!current()) return;
        const result = results.find((entry) => entry.userId === id);
        if (!result?.success) throw new Error('Follow refused');
        if ('alreadyFollowing' in result && result.alreadyFollowing) return;
        people.chooseProfile(id, !chosen);
        notifyFeedRankingChanged(user?.id);
      } catch {
        if (current()) toast.error(t('search.external.followFailed'));
      }
    },
  });
  if (!preview && !chosen && !change.isPending && followData[id]?.isFollowing) return null;
  return (
    <Chip
      size="2xl"
      variant="inverted"
      leading={<AccountAvatar size={22} name={name} source={profile.avatar} account={profile} />}
      trailing={chosen ? <RiCheckLine fill={colors.background} /> : <RiAddLine />}
      accessibilityLabel={username ? `${name} @${username}` : name}
      checked={chosen}
      disabled={change.isPending || (!preview && followData[id]?.isLoading)}
      onPress={() => (preview ? people.chooseProfile(id, !chosen) : change.mutate())}
    >
      {name}
    </Chip>
  );
}

/** Optional enrichment on a chosen topic. The server requires a signed-in
 * reader for topic-specific suggestions, unlike the general People page. */
export function WelcomeTopicProfiles({ topic, people, preview }: Props & { topic?: string }) {
  const { user, canUsePrivateApi } = useAuth();
  const viewer = user?.id;
  const enabled = Boolean(topic && viewer && canUsePrivateApi);
  const filters = useQuery({
    queryKey: viewerQueryKeys.recommendationFilters(viewer),
    queryFn: () => getRecommendationFilters(viewer),
    enabled,
    staleTime: Infinity,
  });
  const excludeTypes = filters.data && deriveExcludeTypes(filters.data).join(',');
  const suggestions = useQuery({
    queryKey: [...viewerQueryKeys.recommendations(viewer, excludeTypes ?? ''), 'topic', topic],
    enabled: enabled && filters.isSuccess,
    queryFn: async ({ signal }) => {
      const response = await authenticatedClient.get<{ recommendations?: ProfileData[] }>(
        '/recommendations',
        {
          params: { topic, limit: 4, ...(excludeTypes ? { excludeTypes } : {}) },
          signal,
        },
      );
      return response.data.recommendations ?? [];
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
  const { suggest } = people;
  useEffect(() => {
    if (suggestions.data?.length) suggest(suggestions.data);
  }, [suggestions.data, suggest]);
  return people.profiles.map((profile) => (
    <ProfileChip key={profile.id} profile={profile} people={people} preview={preview} />
  ));
}
