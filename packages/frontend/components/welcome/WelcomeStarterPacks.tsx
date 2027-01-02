import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Card } from '@oxy.so/bloom/card';
import { ResponsiveGrid } from '@oxy.so/bloom/grid';
import { Muted, Text } from '@oxy.so/bloom/typography';
import { useAuth, useFollow } from '@oxy.so/services/ui/client';
import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import { ProfileCard, ProfileCardSkeletonList } from '@/components/ProfileCard';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { useRecommendations } from '@/hooks/useRecommendations';
import { profileName, type WelcomePeopleState } from './useWelcomePeople';

interface Props {
  people: WelcomePeopleState;
  disabled: boolean;
}

function Retry({ message, retry }: { message: string; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <View style={{ alignItems: 'flex-start', gap: 8 }}>
      <Muted>{message}</Muted>
      <Button size="sm" appearance="subtle" tone="neutral" onPress={retry}>
        {t('common.retry')}
      </Button>
    </View>
  );
}

function Select({
  people,
  disabled,
  ids,
  label,
  single,
}: Props & {
  ids: string[];
  label: string;
  single?: boolean;
}) {
  const { t } = useTranslation();
  const all = ids.every((id) => people.selected.has(id));
  const caption = single
    ? t(all ? 'common.following' : 'common.follow')
    : t(all ? 'welcome.people.followingAll' : 'welcome.people.followAll');
  return (
    <Button
      size="sm"
      tone="neutral"
      inverted={!all}
      appearance={all ? 'outline' : 'solid'}
      pressed={all}
      accessibilityLabel={
        single ? t('welcome.people.followNamed', { name: label }) : `${caption}, ${label}`
      }
      disabled={disabled || ids.every((id) => people.followed.has(id))}
      onPress={() => people.toggle(ids)}
    >
      {caption}
    </Button>
  );
}

function WelcomeStarterPacks({ people, disabled }: Props) {
  const { t } = useTranslation();
  const { packs } = people;
  if (!packs.isPending && !packs.isError && !packs.data?.length) return null;
  return (
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" variant="title-3-bold">
        {t('welcome.people.packsTitle')}
      </Text>
      <Muted>{t('welcome.people.packsDescription')}</Muted>
      {packs.isPending ? (
        <ListSkeleton count={2} />
      ) : packs.isError ? (
        <Retry message={t('welcome.people.loadError')} retry={() => void packs.refetch()} />
      ) : (
        <ResponsiveGrid minItemWidth={258} maxColumns={2}>
          {packs.data.map((pack) => {
            const count = pack.memberCount || pack.ids.length;
            const members = t('welcome.people.packMembers', { count });
            const faces = pack.memberProfiles?.length
              ? pack.memberProfiles.map((member) => ({
                  id: member.id,
                  displayName: member.name?.displayName,
                  username: member.username,
                  uri: member.avatar,
                  color: member.color,
                  kind: member.kind,
                  character: member.character,
                }))
              : (pack.memberAvatars ?? []).map((uri) => ({ uri }));
            return (
              <Card key={pack.id} clipContent contentStyle={{ gap: 12, padding: 16 }}>
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    gap: 8,
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  {faces.length > 0 && (
                    <AccountAvatarGroup items={faces} size={32} max={3} total={count} />
                  )}
                  <Select
                    people={people}
                    ids={pack.ids}
                    disabled={disabled}
                    label={`${pack.name}, ${members}`}
                  />
                </View>
                <View style={{ gap: 2 }}>
                  <Text variant="headline-semibold" numberOfLines={2}>
                    {pack.name}
                  </Text>
                  <Muted numberOfLines={1}>
                    {pack.creator?.username ? `${members} · @${pack.creator.username}` : members}
                  </Muted>
                </View>
              </Card>
            );
          })}
        </ResponsiveGrid>
      )}
    </View>
  );
}

export function WelcomePeople({ people, disabled }: Props) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { recommendations, isLoading, isError, refetch } = useRecommendations();
  // A failed refetch may retain the previous page. Only visible choices
  // belong in the section's Follow all action.
  const visible = isLoading || isError ? [] : recommendations;
  const { followData } = useFollow(visible.map((profile) => profile.id));
  const suggestions = Array.from(
    new Map(
      visible
        .filter(
          (p) =>
            p.id &&
            profileName(p) &&
            p.id !== user?.id &&
            !people.followed.has(p.id) &&
            !followData[p.id]?.isFollowing,
        )
        .map((p) => [p.id, p]),
    ).values(),
  ).slice(0, 12);
  const title = t('welcome.people.suggestionsTitle');
  return (
    <View style={{ gap: 24, paddingHorizontal: 16, paddingTop: 12 }}>
      <WelcomeStarterPacks people={people} disabled={disabled} />
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Text
            accessibilityRole="header"
            variant="title-3-bold"
            style={{ flexGrow: 1, maxWidth: '100%' }}
          >
            {title}
          </Text>
          {suggestions.length > 0 && (
            <Select
              people={people}
              ids={suggestions.map((profile) => profile.id)}
              disabled={disabled}
              label={title}
            />
          )}
        </View>
        <Muted>{t('welcome.people.suggestionsDescription')}</Muted>
        {isLoading ? (
          <ProfileCardSkeletonList count={3} showFollowButton showDivider={false} />
        ) : isError ? (
          <Retry message={t('welcome.people.peopleError')} retry={refetch} />
        ) : !suggestions.length ? (
          <Muted>{t('search.noResults')}</Muted>
        ) : (
          suggestions.map((profile) => (
            <ProfileCard
              key={profile.id}
              profile={profile}
              showDivider={false}
              accessory={
                <Select
                  people={people}
                  single
                  ids={[profile.id]}
                  disabled={disabled}
                  label={profileName(profile)}
                />
              }
            />
          ))
        )}
      </View>
    </View>
  );
}
