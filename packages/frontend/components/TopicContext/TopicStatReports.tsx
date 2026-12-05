import type { TopicContextReport } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { useQuery } from '@tanstack/react-query';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { topicContextService } from '@/services/topicContextService';
import { formatTopicDate } from './formatTopicDate';

const MAX_REPORTS = 10;

function ReportRow({ report, locale }: { report: TopicContextReport; locale: string }) {
  const published = report.publishedAt
    ? formatTopicDate(report.publishedAt.slice(0, 10), locale)
    : null;
  return (
    <View className="border-border gap-0.5 border-b py-2" testID="topic-stat-report">
      <Button href={report.url} target="_blank" size="sm" appearance="plain">
        {report.title}
      </Button>
      <Text className="text-muted-foreground px-3 text-xs">
        {published ? `${report.sourceName} · ${published}` : report.sourceName}
      </Text>
    </View>
  );
}

/**
 * The latest items of the stat's official ReliefWeb feeds: a title, a source and
 * a date each, linking to ReliefWeb. Nothing of a report's text is shown. A feed
 * that cannot be read leaves a short note, never an error screen.
 */
export function TopicStatReports({ topicId, statId }: { topicId: string; statId: string }) {
  const { t, i18n } = useTranslation();
  const { data, isError, isPending } = useQuery({
    queryKey: publicQueryKeys.topicContextReports(topicId, statId),
    queryFn: () => topicContextService.reports(topicId, statId),
    staleTime: 10 * 60 * 1000,
    retry: false,
  });

  if (isPending) return null;
  return (
    <View className="gap-1 px-4 pb-3" testID="topic-stat-reports">
      <Text role="heading" aria-level={2} className="text-foreground text-base font-semibold">
        {t('topicContext.stat.reports')}
      </Text>
      {isError || !data?.length ? (
        <Text className="text-muted-foreground text-sm">
          {t(isError ? 'topicContext.stat.reportsError' : 'topicContext.stat.reportsEmpty')}
        </Text>
      ) : (
        data
          .slice(0, MAX_REPORTS)
          .map((report) => <ReportRow key={report.url} report={report} locale={i18n.language} />)
      )}
    </View>
  );
}
