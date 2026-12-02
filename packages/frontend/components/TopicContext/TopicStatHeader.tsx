import type { TopicContextStatDetail } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatStatValue } from './formatStatValue';
import { formatTopicDate } from './formatTopicDate';

/**
 * What a stat is: its figure, where it comes from and when it was taken.
 *
 * The attribution line is the configured text exactly (`headerText`); without
 * one the figure and its label stand in. The source is always a link out and the
 * date is the configured one, so the screen never states a figure without them.
 */
export function TopicStatHeader({ detail }: { detail: TopicContextStatDetail }) {
  const { t, i18n } = useTranslation();
  const headline = detail.headerText ?? `${formatStatValue(detail.value)} ${detail.label}`;

  return (
    <View className="gap-2 px-4 pb-3 pt-1" testID="topic-stat-header">
      <Text role="heading" aria-level={1} className="text-foreground text-xl font-bold">
        {headline}
      </Text>
      <View className="flex-row flex-wrap items-center gap-x-2">
        <Text className="text-muted-foreground text-sm">{t('topicContext.stat.source')}</Text>
        <Button href={detail.sourceUrl} target="_blank" size="sm" appearance="plain">
          {detail.sourceName}
        </Button>
        <Text className="text-muted-foreground text-sm">
          {t('topicContext.asOf', { date: formatTopicDate(detail.asOf, i18n.language) })}
        </Text>
      </View>
    </View>
  );
}
