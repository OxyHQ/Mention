import type { TopicContext } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { StatItem, StatsRow } from '@/components/StatsRow';
import { formatStatValue } from './formatStatValue';
import { formatTopicDate } from './formatTopicDate';
import { topicStatHref } from './topicStatHref';

interface TopicContextCardProps {
  topic: TopicContext;
  onDismiss: () => void;
}

/**
 * "Context from Mention": what Mention states about a topic above its results.
 *
 * Not a post: it has a frame of its own, no author and no engagement actions.
 * Everything in it is configuration, nothing is computed, and every link goes to
 * a page outside Mention (or to the screen behind a stat).
 */
export function TopicContextCard({ topic, onDismiss }: TopicContextCardProps) {
  const { t, i18n } = useTranslation();
  const hasSources = topic.sources.length > 0;
  const hasDonations = topic.donations.length > 0;

  return (
    <View
      role="region"
      aria-label={t('topicContext.label')}
      className="bg-card border-border mx-3 my-2 gap-3 rounded-2xl border p-4"
      testID={`topic-context-${topic.id}`}
    >
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-muted-foreground text-xs font-semibold uppercase">
          {t('topicContext.label')}
        </Text>
        <Button
          icon={RiCloseLine}
          size="sm"
          tone="neutral"
          appearance="plain"
          accessibilityLabel={t('topicContext.dismiss')}
          onPress={onDismiss}
        />
      </View>

      {topic.title ? (
        <Text role="heading" aria-level={2} className="text-foreground text-lg font-bold">
          {topic.title}
        </Text>
      ) : null}
      <Text className="text-foreground text-sm leading-5">{topic.body}</Text>

      {topic.statements?.map((statement) => (
        // The claim and the document it comes from stay together, always.
        <View
          key={statement.source.url}
          className="items-start gap-1"
          testID="topic-context-statement"
        >
          <Text className="text-foreground text-sm leading-5">{statement.text}</Text>
          <Button href={statement.source.url} target="_blank" size="sm" appearance="plain">
            {statement.source.label}
          </Button>
        </View>
      ))}

      {topic.stats.length > 0 ? (
        <StatsRow>
          {topic.stats.map((stat) => (
            <StatItem
              key={stat.id}
              label={stat.label}
              value={formatStatValue(stat.value)}
              href={topicStatHref(topic.id, stat.id)}
            />
          ))}
        </StatsRow>
      ) : null}

      {hasSources ? (
        <View className="gap-1">
          <Text
            role="heading"
            aria-level={3}
            className="text-muted-foreground text-xs font-semibold"
          >
            {t('topicContext.sources')}
          </Text>
          <View className="flex-row flex-wrap gap-x-3 gap-y-1">
            {topic.sources.map((source) => (
              <Button
                key={source.url}
                href={source.url}
                target="_blank"
                size="sm"
                appearance="plain"
              >
                {source.label}
              </Button>
            ))}
          </View>
        </View>
      ) : null}

      {topic.asOf ? (
        <Text className="text-muted-foreground text-xs">
          {t('topicContext.asOf', { date: formatTopicDate(topic.asOf, i18n.language) })}
        </Text>
      ) : null}

      {hasDonations ? (
        <View className="border-border gap-2 border-t pt-3" testID="topic-context-donations">
          <Text role="heading" aria-level={3} className="text-foreground text-sm font-semibold">
            {t('topicContext.donate.heading')}
          </Text>
          <Text className="text-muted-foreground text-xs">{t('topicContext.donate.note')}</Text>
          <View className="flex-row flex-wrap gap-2">
            {topic.donations.map((donation) => (
              <Button
                key={donation.url}
                href={donation.url}
                target="_blank"
                tone="action"
                appearance="subtle"
                accessibilityLabel={`${donation.label}. ${donation.ngoName}`}
              >
                {donation.label}
              </Button>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
