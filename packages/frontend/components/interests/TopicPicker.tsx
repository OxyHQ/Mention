import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Chip } from '@oxy.so/bloom/chip';
import { useDebouncedValue } from '@oxy.so/bloom/hooks';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { Muted } from '@oxy.so/bloom/typography';
import { useQuery } from '@tanstack/react-query';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { FRIENDS_AND_FAMILY, useTopicFollows, type TopicChoices } from '@/hooks/useTopicFollows';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicService } from '@/services/topicService';
import { authenticatedClient } from '@/utils/api';

interface Topic {
  slug: string;
  displayName?: string;
}

interface PickerProps {
  query: string;
  /** Welcome keeps the selection above its steps, including in a local preview. */
  choices?: TopicChoices;
  profiles?: (topic: string | undefined) => ReactNode;
}

export function TopicPicker({ choices, ...props }: PickerProps) {
  return choices ? <Grid {...props} choices={choices} /> : <AccountGrid {...props} />;
}

function AccountGrid(props: PickerProps) {
  const choices = useTopicFollows();
  return <Grid key={choices.viewer} {...props} choices={choices} />;
}

function Grid({ query, choices, profiles }: PickerProps & { choices: TopicChoices }) {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage;
  const search = query.trim();
  const catalogue = useQuery({
    queryKey: [...publicQueryKeys.topicCatalogue(search), locale],
    queryFn: () => (search ? topicService.search(search, 40) : topicService.getCategories(locale)),
    staleTime: 5 * 60_000,
    retry: false,
  });

  // Only a deliberate choice starts discovery. Never resolve every visible chip,
  // or fan out from all the topics in an existing account's list at startup.
  const [last, setLast] = useState<string>();
  const [previous, setPrevious] = useState<Topic[]>([]);
  const debounced = useDebouncedValue(last, 350);
  const seed =
    !search && last === debounced && last && choices.selected.has(last) ? last : undefined;
  const related = useQuery({
    queryKey: [...publicQueryKeys.topicCatalogue(''), 'related', locale, seed],
    enabled: !!seed,
    queryFn: async ({ signal }) => {
      if (!seed) return [];
      const response = await authenticatedClient.get<{ related?: { topic: Topic }[] }>(
        `/topics/${encodeURIComponent(seed)}/related`,
        { params: { locale, limit: 12 }, signal },
      );
      return response.data.related?.map(({ topic }) => topic) ?? [];
    },
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (catalogue.isLoading) return <SettingsSkeleton />;
  const visible = new Map<string, Topic>();
  if (!search)
    visible.set(FRIENDS_AND_FAMILY, {
      slug: FRIENDS_AND_FAMILY,
      displayName: t('welcome.interests.friends'),
    });
  for (const topic of catalogue.data ?? []) {
    if (topic.slug && topic.slug !== FRIENDS_AND_FAMILY) visible.set(topic.slug, topic);
  }
  // Keep a related chip's position and localized name while its own
  // suggestions load. Rotate the oldest unselected chips out first.
  const extra = new Map(previous.map((topic) => [topic.slug, topic]));
  if (!search) {
    let added = 0;
    for (const topic of related.data ?? []) {
      if (!topic?.slug || visible.has(topic.slug) || extra.has(topic.slug)) continue;
      extra.set(topic.slug, topic);
      if (++added === 5) break;
    }
    for (const slug of extra.keys()) {
      if (extra.size <= 24) break;
      if (!choices.selected.has(slug)) extra.delete(slug);
    }
    for (const [slug, topic] of extra) visible.set(slug, topic);
    for (const slug of choices.selected) {
      if (!visible.has(slug)) visible.set(slug, { slug });
    }
  }

  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
      {!choices.preview && !choices.connected ? (
        <Muted>{t('settings.interests.signInRequired')}</Muted>
      ) : null}
      {catalogue.isError || choices.loadError ? (
        <View style={{ alignItems: 'flex-start', gap: 8 }}>
          <Muted>
            {t(
              catalogue.isError
                ? 'settings.interests.loadError'
                : 'settings.interests.followUnavailable',
            )}
          </Muted>
          <Button
            size="sm"
            appearance="subtle"
            tone="neutral"
            onPress={() => {
              if (catalogue.isError) void catalogue.refetch();
              choices.retry();
            }}
          >
            {t('common.retry')}
          </Button>
        </View>
      ) : !catalogue.data?.length ? (
        <Muted>
          {search
            ? t('settings.interests.noMatches', { query: search })
            : t('settings.interests.noTopics')}
        </Muted>
      ) : null}
      {choices.saveError ? (
        <Muted accessibilityRole="alert">{t('settings.interests.followUnavailable')}</Muted>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {Array.from(visible.values(), ({ slug, displayName }) => {
          const selected = choices.selected.has(slug);
          const label = displayName || slug.replaceAll(/[-_]/g, ' ');
          return (
            <Chip
              key={slug}
              size="2xl"
              variant="inverted"
              leading={selected ? <RiCheckLine fill={colors.background} /> : <RiAddLine />}
              checked={selected}
              disabled={!choices.ready(slug)}
              onPress={() => {
                choices.toggle(slug);
                if (!search && slug !== FRIENDS_AND_FAMILY) {
                  if (related.data?.length) setPrevious(Array.from(extra.values()));
                  if (!selected) setLast(slug);
                }
              }}
              accessibilityLabel={t(
                selected
                  ? 'settings.interests.chipUnfollow'
                  : choices.disabledHere.has(slug)
                    ? 'settings.interests.chipOffHere'
                    : 'settings.interests.chipFollow',
                { topic: label },
              )}
            >
              {label}
            </Chip>
          );
        })}
        {!search ? profiles?.(seed) : null}
      </View>
      {!search && choices.selected.has(FRIENDS_AND_FAMILY) ? (
        <Muted>{t('welcome.interests.friendsHint')}</Muted>
      ) : null}
    </View>
  );
}
