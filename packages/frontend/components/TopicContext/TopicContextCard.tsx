import type { TopicContext } from '@mention/shared-types';
import { Link } from '@/lib/navigation/router';
import { LinkSurface } from '@/components/common/LinkSurface';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { TopicSourceLink } from './TopicSourceLink';
import { formatStatValue } from './formatStatValue';
import { formatTopicDate } from './formatTopicDate';
import { topicForStat, topicStatHref } from './topicStatHref';

/** How many stats fit the notice: the topic's first ones, in configured order. */
const SHOWN_STATS = 3;

interface TopicContextCardProps {
  topic: TopicContext;
  trend?: string;
  notices?: readonly TopicContext[];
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
export function TopicContextCard({ topic, trend, notices, className }: TopicContextCardProps) {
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
        <View className="max-w-full flex-row flex-wrap gap-x-5 gap-y-2">
          {stats.map((stat) => {
            const unambiguous = trend && notices && topicForStat(notices, stat.id)?.id === topic.id;
            const href = topicStatHref(topic.id, stat.id, unambiguous ? trend : undefined);
            if (!href) return null;
            return (
              <Link key={stat.id} href={href} asChild>
                <LinkSurface
                  accessibilityRole="link"
                  className="group min-w-0 max-w-full shrink items-start gap-0.5"
                >
                  <Text className="text-muted-foreground" style={styles.label}>
                    {stat.label}
                  </Text>
                  <Text className="text-foreground group-hover:underline" style={styles.value}>
                    {formatStatValue(stat.value)}
                  </Text>
                </LinkSurface>
              </Link>
            );
          })}
        </View>
      ) : null}

      {topic.asOf ? (
        <Text className="max-w-full text-muted-foreground text-xs">
          {t('topicContext.asOf', { date: formatTopicDate(topic.asOf, i18n.language) })}
        </Text>
      ) : null}

      {topic.statements?.map(({ source }) => (
        <TopicSourceLink key={source.url} url={source.url} label={source.label} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  label: { maxWidth: '100%', fontSize: 14, lineHeight: 18 },
  value: { maxWidth: '100%', fontSize: 17, fontWeight: '700', lineHeight: 21 },
});
