import { Button } from '@oxy.so/bloom/button';
import { Screen } from '@oxy.so/bloom/screen';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useLocalSearchParams } from '@/lib/navigation/router';
import { useQuery } from '@tanstack/react-query';
import { PageHeader } from '@oxy.so/bloom/page-header';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { OxyDotsHorizontal } from '@oxy.so/bloom/icons/OxyDotsHorizontal';
import { OxyReport } from '@oxy.so/bloom/icons/OxyReport';
import { RiShare2Line } from '@oxy.so/bloom/icons/RiShare2Line';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import Feed from '@/components/Feed/Feed';
import type { FeedType } from '@mention/shared-types';
import { TopicContextNotices } from '@/components/TopicContext/TopicContextNotices';
import { SEO } from '@/components/SEO';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { useDeckAvailable } from '@/components/deck/useDeckAvailable';
import { useDeckSettings } from '@/components/deck/deckSettings';
import { useContextColumnAvailable } from '@/components/shell/feedColumns';
import { TopicInlineWidgets } from '@/components/topic/TopicWidgets';
import { WEB_BASE_URL } from '@/config';
import { useTrendItemMenu } from '@/hooks/useTrendItemMenu';
import { ReportModal } from '@/components/report/LazyReportModal';
import { reportService } from '@/services/reportService';
import { presentSheet } from '@/utils/sheet';
import { trendingService } from '@/services/trendingService';
import { useTrendsStore } from '@/stores/trendsStore';
import { useTopicRailStore } from '@/stores/topicRailStore';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import { shareLink } from '@/utils/shareLink';
import { createTokenStyles } from '@oxy.so/bloom/theme';

const useTextStyles = createTokenStyles((t) => ({
  category: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.3,
    color: t.mutedForeground,
    fontWeight: '500',
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  heading: { fontSize: 28, lineHeight: 32, fontWeight: '700', marginBottom: 8 },
  updated: { fontSize: 12, lineHeight: 16, color: t.mutedForeground, marginBottom: 12 },
  stats: { fontSize: 14, lineHeight: 20, marginBottom: 8 },
  summary: { fontSize: 14, lineHeight: 20, color: t.mutedForeground, marginBottom: 8 },
}));

/** How the topic's posts are ordered. `top` is the default, as on the mock. */
type TopicSort = 'top' | 'latest';

export default function TrendScreen() {
  const textStyles = useTextStyles();
  // The TERM is the whole address. Everything shown about the trend is
  // resolved from it, never carried alongside it.
  const { name } = useLocalSearchParams<{ name: string }>();
  const { t } = useTranslation();
  const locale = useBloomLocale();

  const term = name || '';
  const [sort, setSort] = useState<TopicSort>('top');

  /*
   * The label comes from the live trends the app already holds when the term
   * is one of them — instant, and correct by construction because it is the
   * same state every other surface renders. A cold deep link has no such
   * entry and falls back to the fetched topic, then to the term itself.
   */
  const listed = useTrendsStore((state) => state.trends.find((trend) => trend.text === term));

  /*
   * The numbers this page states: updated time, people, volume, curve and
   * neighbours. Stored facts and counts only, see `GET /trending/topic`.
   */
  const { data: topic } = useQuery({
    queryKey: publicQueryKeys.trendTopic(term),
    queryFn: () => trendingService.getTrendTopic(term),
    enabled: term.length > 0,
    staleTime: 60_000,
  });

  /*
   * A stored description, when the trend has one. New trends carry none, and
   * the page is complete without it: its numbers already say what is happening.
   * Requested per open, as before — the request is the demand signal.
   */
  const { data: detail } = useQuery({
    queryKey: publicQueryKeys.trendSummary(term),
    queryFn: () => trendingService.getTrendDetail(term),
    enabled: term.length > 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });

  /*
   * `trend|<term>`, NOT `topic|<term>`: the trend feed matches the same union
   * of extracted terms, hashtags and topic slugs that detection counted, so a
   * trend detected purely from prose still opens onto its posts. The `|top`
   * suffix ranks the same posts; latest is the bare descriptor.
   */
  const feedType = useMemo(
    () => (sort === 'top' ? `trend|${term}|top` : `trend|${term}`) as FeedType,
    [term, sort],
  );

  // Tell the right rail which topic is open, so its widgets sit above the
  // shared ones. Cleared on leave, so they cannot outlive this page.
  const panel = useOptionalPanelRouter();
  const contextAvailable = useContextColumnAvailable();
  const deckAvailable = useDeckAvailable();
  const deckEnabled = useDeckSettings((state) => state.deckEnabled);
  const hasRail =
    Platform.OS === 'web' && contextAvailable && !panel && !(deckAvailable && deckEnabled);
  const setTopicRailTerm = useTopicRailStore((state) => state.setTerm);
  useEffect(() => {
    if (!hasRail) return;
    setTopicRailTerm(term || null);
    return () => setTopicRailTerm(null);
  }, [hasRail, term, setTopicRailTerm]);

  const heading = topic?.displayName || listed?.displayName || detail?.displayName || term;
  const summary = detail?.description;
  const category = topic?.category ?? listed?.category ?? detail?.category;
  const categoryLabel = category ? t(`trend.category.${category}`, { defaultValue: '' }) : '';

  const updatedLabel = topic?.updatedAt
    ? t('trend.topic.updated', {
        time: formatRelativeTime(new Date(topic.updatedAt), locale, { style: 'short' }),
        defaultValue: 'Actualizado {{time}}',
      })
    : null;

  const statsLabel =
    topic?.authorCount !== undefined && topic.volume !== undefined
      ? t('trend.topic.stats', {
          authors: topic.authorCount,
          posts: topic.volume,
          hours: topic?.windowHours ?? 0,
          defaultValue: '{{authors}} personas, {{posts}} publicaciones en las últimas {{hours}} h',
        })
      : null;

  // Share goes to this topic's own page, whether or not the term is in the
  // current batch — the link is the same either way.
  const shareTopic = () => {
    void shareLink({
      title: heading,
      url: `${WEB_BASE_URL}/t/${encodeURIComponent(term)}`,
      copiedToast: t('widgetMenu.linkCopied'),
      errorToast: t('widgetMenu.shareFailed'),
    });
  };

  // The ⋯ menu acts on a trend row (hide it from the rail), so it only exists
  // when this term is in the live batch to hide.
  const getTrendMenuActions = useTrendItemMenu();

  const trendActions = listed ? getTrendMenuActions(listed) : null;

  // Reporting a trend stores it for Mention's moderators (`reportedType: 'trend'`).
  const reportTopic = () => {
    void presentSheet((surface) => (
      <ReportModal
        visible={true}
        onClose={() => surface.dismiss()}
        onSubmit={async (categories, details) => {
          surface.dismiss();
          const success = await reportService.reportTrend(term, categories, details);
          if (success) {
            toast(
              t('report.thankYou', {
                defaultValue: 'Thank you for helping keep our community safe.',
              }),
              { type: 'success' },
            );
          } else {
            toast(t('report.failed', { defaultValue: 'Failed to submit report.' }), {
              type: 'error',
            });
          }
        }}
      />
    ));
  };

  const headerActions = (
    <Button.Group accessibilityLabel={t('trend.topic.actions', { defaultValue: 'Acciones' })}>
      <Button
        iconOnly
        leadingIcon={OxyReport}
        accessibilityLabel={t('trend.topic.report', { defaultValue: 'Reportar' })}
        onPress={reportTopic}
      />
      <Button
        iconOnly
        leadingIcon={RiShare2Line}
        accessibilityLabel={t('widgetMenu.share', { defaultValue: 'Compartir' })}
        onPress={shareTopic}
      />
      {trendActions ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild label={t('trend.topic.more', { defaultValue: 'Más' })}>
            <Button
              iconOnly
              leadingIcon={OxyDotsHorizontal}
              accessibilityLabel={t('trend.topic.more', { defaultValue: 'Más' })}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent label={heading}>
            <DropdownMenuItem onPress={trendActions.onNotInterested}>
              {t('widgetMenu.notInterested', { defaultValue: 'No me interesa' })}
            </DropdownMenuItem>
            <DropdownMenuItem onPress={trendActions.onShare}>
              {t('widgetMenu.share', { defaultValue: 'Compartir' })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Button.Group>
  );

  const listHeader = useMemo(
    () => (
      <>
        <View className="px-4 pb-2">
          <Text style={textStyles.category}>
            {categoryLabel || t('trend.trendingLabel', { defaultValue: 'Trending' })}
          </Text>
          <Text style={textStyles.heading}>{heading}</Text>
          <TopicContextNotices surface="trend" query={term} />
          {updatedLabel ? <Text style={textStyles.updated}>{updatedLabel}</Text> : null}
          {statsLabel ? <Text style={textStyles.stats}>{statsLabel}</Text> : null}
          {summary ? <Text style={textStyles.summary}>{summary}</Text> : null}
        </View>
        {!hasRail && term ? <TopicInlineWidgets term={term} /> : null}
        <Tabs
          testID="topic-tabs"
          value={sort}
          onValueChange={(value) => setSort(value as TopicSort)}
          variant="underline"
          // Pressing the sort you are on reselects the screen: back to the top, then a reload.
          pressOpenTab="reselect"
          label={t('trend.topic.order', { defaultValue: 'Orden' })}
        >
          <TabsTrigger value="top" label={t('trend.topic.sortTop', { defaultValue: 'Top' })} />
          <TabsTrigger
            value="latest"
            label={t('trend.topic.sortLatest', { defaultValue: 'Latest' })}
          />
        </Tabs>
      </>
    ),
    [hasRail, heading, summary, categoryLabel, updatedLabel, statsLabel, term, sort, t, textStyles],
  );

  return (
    <Screen
      scroll="auto"
      header={
        <PageHeader
          title={heading}
          backLabel={t('common.back', { defaultValue: 'Back' })}
          actions={headerActions}
        />
      }
    >
      <SEO
        robots="index,follow"
        title={t('seo.trend.title', { topic: heading, defaultValue: '{{topic}} - Mention' })}
        description={t('seo.trend.description', {
          topic: heading,
          defaultValue: 'Posts about {{topic}} on Mention',
        })}
      />

      <Feed type={feedType} listHeaderComponent={listHeader} />
    </Screen>
  );
}
