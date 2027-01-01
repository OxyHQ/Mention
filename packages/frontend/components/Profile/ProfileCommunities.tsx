import { memo, useState } from 'react';
import { View, Text, Image } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { useCachedUserSnapshot } from '@/hooks/useCachedUser';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import type { ProfileCommunitiesProps, Community } from './types';
import { profileHrefForUser } from './profileRoute';

/**
 * Profile communities section
 * Displays communities the user is a member of
 */
export const ProfileCommunities = memo(function ProfileCommunities({
  communities,
}: ProfileCommunitiesProps) {
  const { t } = useTranslation();

  if (!communities || communities.length === 0) {
    return null;
  }

  return (
    <View className="mt-4">
      <Text className="text-foreground text-sm font-bold mb-3">{t('profile.communities')}</Text>
      {communities.map((community, index) => (
        <CommunityCard key={community.id || index} community={community} />
      ))}
    </View>
  );
});

const CommunityCard = memo(function CommunityCard({ community }: { community: Community }) {
  const router = useRouter();
  const { t } = useTranslation();
  const { oxyServices } = useAuth();
  const cached = useCachedUserSnapshot(community.id);
  const [opening, setOpening] = useState(false);

  // A community is an Oxy profile. Resolve a missing handle only on tap,
  // without issuing a request for every card on someone else's profile.
  const handleViewPress = async () => {
    if (!community.id || opening) return;
    setOpening(true);
    try {
      const profile = cached?.username ? cached : await oxyServices.users.get(community.id);
      const href = profileHrefForUser(profile);
      if (href) router.push(href);
      else toast.error(t('profile.notFound.title'));
    } catch {
      toast.error(t('profile.loadFailed'));
    } finally {
      setOpening(false);
    }
  };

  return (
    <View className="bg-muted border border-border rounded-xl p-3 mb-3">
      <View className="flex-row mb-3 gap-3">
        {community.icon && (
          <View className="rounded-lg overflow-hidden" style={{ width: 100, height: 100 }}>
            <Image
              source={{ uri: community.icon }}
              resizeMode="cover"
              className="flex-1 overflow-hidden"
            />
          </View>
        )}
        <View className="flex-1">
          <Text className="text-foreground text-base font-bold mb-1">{community.name}</Text>
          {community.description && (
            <Text className="text-muted-foreground text-sm mb-2" style={{ lineHeight: 18 }}>
              {community.description}
            </Text>
          )}
          {community.memberCount && (
            <View className="flex-row items-center mb-3">
              <Text className="text-muted-foreground text-[13px]">
                {t('profile.memberCount', {
                  count: community.memberCount,
                  defaultValue: `${community.memberCount} Members`,
                })}
              </Text>
            </View>
          )}
        </View>
      </View>
      {community.id ? (
        <Button appearance="plain" loading={opening} onPress={handleViewPress}>
          {t('profile.view')}
        </Button>
      ) : null}
    </View>
  );
});
