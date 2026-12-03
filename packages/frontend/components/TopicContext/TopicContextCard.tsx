import type { TopicContext } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { StyleSheet, Text, type TextStyle, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { StatItem, StatsRow } from '@/components/StatsRow';
import { formatStatValue } from './formatStatValue';
import { formatTopicDate } from './formatTopicDate';
import { topicStatHref } from './topicStatHref';

/** How many stats fit the notice: the topic's first ones, in configured order. */
const SHOWN_STATS = 3;

/**
 * Lets a source link's label wrap. Bloom's web Button is `white-space: nowrap`,
 * and its label does not shrink on native; either way a long label runs off the
 * card. React Native's types do not list the two CSS keys.
 */
const WRAPPING_LABEL = {
  flexShrink: 1,
  minWidth: 0,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
} as TextStyle;

interface TopicContextCardProps {
  topic: TopicContext;
  /** Spacing from the host, when it does not already inset the notice. */
  className?: string;
}

/**
 * What Mention states about a topic, compact enough to sit in a screen's title
 * header: the short text, its figures, the date and the documents of any
 * attributed claim, as links. It cannot be closed.
 *
 * Everything in it is configuration, nothing is computed, and every link goes to
 * a page outside Mention (or to the screen behind a stat).
 */
export function TopicContextCard({ topic, className }: TopicContextCardProps) {
  const { t, i18n } = useTranslation();
  const stats = topic.stats.slice(0, SHOWN_STATS);

  return (
    <View
      role="region"
      aria-label={t('topicContext.label')}
      className={`min-w-0 max-w-full items-start gap-2 py-1 ${className ?? ''}`}
      testID={`topic-context-${topic.id}`}
    >
      <Text className="max-w-full text-foreground text-sm leading-5">{topic.body}</Text>

      {stats.length > 0 ? (
        <StatsRow>
          {stats.map((stat) => (
            <StatItem
              key={stat.id}
              label={stat.label}
              value={formatStatValue(stat.value)}
              href={topicStatHref(topic.id, stat.id)}
            />
          ))}
        </StatsRow>
      ) : null}

      {topic.asOf ? (
        <Text className="max-w-full text-muted-foreground text-xs">
          {t('topicContext.asOf', { date: formatTopicDate(topic.asOf, i18n.language) })}
        </Text>
      ) : null}

      {topic.statements?.map(({ source }) => (
        <Button
          key={source.url}
          href={source.url}
          target="_blank"
          size="sm"
          appearance="plain"
          style={styles.sourceLink}
          textStyle={WRAPPING_LABEL}
        >
          {source.label}
        </Button>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  /** As wide as its label, and never wider than the card. */
  sourceLink: { maxWidth: '100%', flexShrink: 1, minWidth: 0 },
});
