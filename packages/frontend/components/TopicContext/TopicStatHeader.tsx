import type { TopicContextStatDetail } from '@mention/shared-types';
import { TopicSourceLink } from './TopicSourceLink';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { formatStatValue } from './formatStatValue';
import { formatTopicDate } from './formatTopicDate';

/**
 * A configured attribution can already contain the source and reporting date.
 * Split only that exact form. Preserve the entire date clause (e.g. the
 * projection period may differ from the publication date).
 */
function attributedHeader(detail: TopicContextStatDetail, locale: string) {
  const parts = detail.headerText?.split(` · ${detail.sourceName} · `);
  if (!parts || parts.length !== 2 || !parts[0] || !parts[1] || !detail.asOf) return;
  const [title, period] = parts;
  // The API uses short dates and can fall back to English for untranslated copy.
  const matchesDate = [locale, 'en-GB', 'en-US'].some((language) => {
    const date = formatTopicDate(detail.asOf, language, 'short');
    return period === date || period.endsWith(` ${date}`);
  });
  if (matchesDate) return { title, period };
}

export function TopicStatHeader({ detail }: { detail: TopicContextStatDetail }) {
  const { t, i18n } = useTranslation();
  const attribution = attributedHeader(detail, i18n.language);
  const headline =
    attribution?.title ?? detail.headerText ?? `${formatStatValue(detail.value)} ${detail.label}`;

  return (
    <View className="gap-2 px-4 pb-3 pt-1" testID="topic-stat-header">
      <Text
        role="heading"
        aria-level={1}
        accessibilityLabel={attribution && detail.headerText}
        className="text-foreground text-xl font-bold"
      >
        {headline}
      </Text>
      <View className="flex-row flex-wrap items-center gap-x-2">
        {!attribution && (
          <Text className="text-muted-foreground text-sm">{t('topicContext.stat.source')}</Text>
        )}
        <TopicSourceLink url={detail.sourceUrl} label={detail.sourceName} />
        <Text className="text-muted-foreground text-sm">
          {attribution?.period ??
            t('topicContext.asOf', { date: formatTopicDate(detail.asOf, i18n.language) })}
        </Text>
      </View>
    </View>
  );
}
