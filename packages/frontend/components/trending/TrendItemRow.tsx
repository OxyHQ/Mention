import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import { lazy, memo, Suspense, useMemo } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { RiArrowDownLine } from '@oxy.so/bloom/icons/RiArrowDownLine';
import { RiArrowUpLine } from '@oxy.so/bloom/icons/RiArrowUpLine';
import { Sparkline } from '@oxy.so/bloom/chart-cards/sparkline';
import { useTheme } from '@oxy.so/bloom/theme';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { formatCompactNumber } from '@/utils/formatNumber';
import {
  cashtagIcon,
  cashtagMark,
  cashtagTrendSymbol,
  type CashtagDefinition,
} from '@/utils/cashtags';
import { WidgetItemMenu, type WidgetItemMenuActions } from '@/components/widgets/WidgetItemMenu';
import type { Trend } from '@/interfaces/Trend';
import type { BloomIcon } from '@/components/settings/RowIcon';
import { getTrendBadge } from './trendBadge';

const FaircoinTrendPrice = lazy(() => import('@/components/Faircoin/FaircoinTrendPrice'));

/** Faces shown beside a trend. Matches what the server stores per trend. */
const TREND_FACE_SIZE = 18;

/**
 * One trend, shared by every surface that lists them (the right-rail widget,
 * Explore › Trending, the in-feed card).
 *
 * The row ends in a volume sparkline drawn from `trend.series` — the real
 * history of this trend's `volume` across the stored trending batches. An
 * earlier version of this chart had THREE HARDCODED polylines picked by
 * `trend.direction`, so every rising trend drew the same curve whatever its
 * numbers; that was invented shape presented as measurement and it was deleted.
 *
 * The rules that keep the replacement honest:
 *
 *  - Geometry comes from the series and nothing else. There is no fallback
 *    shape, no interpolation and no padding of a short series.
 *  - No series ⇒ NO CHART. The server omits `series` for a trend it has watched
 *    across too few batches to draw (the floor is
 *    `MtnConfig.trending.series.minPoints`, applied server-side so there is one
 *    authority for it). Those rows fall back to the direction arrow, which is a
 *    single honest bit derived from `momentum` — never a flat placeholder line.
 *  - A genuinely FLAT series still draws, as a flat line. That is the
 *    measurement, not a stand-in for missing data, and suppressing it would make
 *    the chart's presence a hidden signal a reader cannot interpret.
 *
 * The arrow and the chart are alternatives, never both: they answer the same
 * question at different resolutions, and the widget column — the narrowest
 * surface a trend appears in, now also carrying a leading ordinal — has no
 * horizontal budget to spend saying it twice.
 */

/** Arrow shown for a rising or falling trend; a flat trend gets no glyph. */
const DIRECTION_ICON: Record<Trend['direction'], BloomIcon | null> = {
  up: RiArrowUpLine,
  down: RiArrowDownLine,
  flat: null,
};

const DIRECTION_ICON_SIZE = 16;

// Two points form a line; the server owns the minimum history policy.
const MIN_POLYLINE_POINTS = 2;

/**
 * The line above the name: what KIND of thing this is, and how big it is.
 *
 * Reads the CATEGORY rather than the row's `type`, because `type` is provenance
 * (was it spelled with a `#`) and a reader has no use for that — "Sports" says
 * something, "Trending hashtag" says how the data was stored. Falls back to a
 * bare "Trending" when nothing was assigned; never invents a category.
 *
 * The count is DISTINCT AUTHORS when known, not posts: it is the number the
 * trend actually qualified on, and "312 people" is a far stronger claim than
 * "312 posts", which one account could have written.
 */
function getTrendLabel(trend: Trend, t: TFunction, symbolName?: string): string {
  const category = trend.category
    ? t(`trend.category.${trend.category}`, { defaultValue: '' })
    : '';
  const kind = symbolName || category || t('trend.trendingLabel', { defaultValue: 'Trending' });

  // A symbol reports how many posts used it, across all its aliases.
  if (!symbolName && trend.authorCount && trend.authorCount > 0) {
    return `${kind} · ${t('trend.peopleCount', {
      count: trend.authorCount,
      formatted: formatCompactNumber(trend.authorCount),
      defaultValue: `${formatCompactNumber(trend.authorCount)} people`,
    })}`;
  }
  if (trend.volume > 0) {
    return `${kind} · ${t('trend.postCount', {
      count: trend.volume,
      formatted: formatCompactNumber(trend.volume),
      defaultValue: `${formatCompactNumber(trend.volume)} posts`,
    })}`;
  }
  return kind;
}

function CashtagTitle({
  entry,
  icon: Icon,
  size,
  className,
}: {
  entry: CashtagDefinition;
  icon?: BloomIcon;
  size: number;
  className: string;
}) {
  const { colors } = useTheme();
  return (
    <View className="flex-row items-center gap-0.5">
      {Icon ? <Icon width={size} height={size} fill={colors.text} /> : null}
      <Text className={className} numberOfLines={1} accessibilityLabel={`$${entry.symbol}`}>
        {Icon ? entry.symbol : cashtagMark(entry)}
      </Text>
    </View>
  );
}

interface TrendItemRowProps {
  trend: Trend;
  onPress: (trend: Trend) => void;
  /** What the ⋯ menu of this trend does; omit to hide the button. */
  getMenuActions?: (trend: Trend) => WidgetItemMenuActions;
  showBorder?: boolean;
  size?: 'compact' | 'large';
  /**
   * 1-based position in the RENDERED list, not `trend.rank`.
   *
   * `rank` is the rank across the whole unfiltered batch, while every surface
   * caps its list and drops the trends the reader hid — so painting `rank` shows
   * gaps (1, 2, 5, 9) as soon as one is hidden. Omitted where a list ordinal
   * would be meaningless.
   */
  ordinal?: number;
}

export const TrendItemRow = memo(function TrendItemRow({
  trend,
  onPress,
  getMenuActions,
  showBorder = false,
  size = 'compact',
  ordinal,
}: TrendItemRowProps) {
  const theme = useTheme();
  const { t } = useTranslation();
  const isLarge = size === 'large';
  const symbol = trend.type === 'cashtag' ? cashtagTrendSymbol(trend.text) : undefined;
  const ticker = symbol && `$${symbol.symbol}`;
  const titleClass = `text-foreground font-bold ${isLarge ? 'text-[16px]' : 'text-[14px]'}`;
  const series = trend.series && trend.series.length >= MIN_POLYLINE_POINTS ? trend.series : null;
  const DirectionIcon = series ? null : DIRECTION_ICON[trend.direction || 'flat'];
  const badge = getTrendBadge(trend, t);
  // Faces are evidence that real accounts are behind the trend, so they only
  // appear where there is room to read them alongside everything else.
  const faces = useMemo(
    () =>
      isLarge
        ? (trend.actors ?? []).map((actor) => ({
            id: actor.id,
            uri: actor.avatar,
            kind: actor.kind,
            character: actor.character,
            color: actor.color,
            displayName: actor.name?.displayName,
            username: getNormalizedUserHandle(actor) ?? undefined,
          }))
        : [],
    [isLarge, trend.actors],
  );

  return (
    <TouchableOpacity
      className={`web:cursor-pointer flex-row items-center justify-between ${isLarge ? 'py-3' : 'py-1.5'} ${showBorder ? 'border-border' : ''}`}
      style={showBorder && styles.itemBorder}
      onPress={() => onPress(trend)}
      accessibilityRole="button"
      activeOpacity={0.7}
    >
      {/*
        Top-aligned, not centred: the title may now wrap to two lines, and a
        vertically centred ordinal would float against the middle of the text
        block instead of sitting beside the row it numbers.
      */}
      <View className="flex-1 flex-row items-start justify-between mr-2">
        {ordinal !== undefined ? (
          <Text
            className={`text-muted-foreground mr-2 font-semibold ${isLarge ? 'text-[15px]' : 'text-[13px]'}`}
            style={styles.ordinal}
          >
            {ordinal}
          </Text>
        ) : null}
        <View className="flex-1 mr-3">
          <View className="flex-row items-center mb-0.5">
            <Text className={`text-muted-foreground ${isLarge ? 'text-[13px]' : 'text-[12px]'}`}>
              {getTrendLabel(trend, t, symbol?.name)}
            </Text>
            {badge ? (
              <View
                className={`ml-2 rounded-full px-1.5 py-0.5 ${
                  badge.tone === 'hot'
                    ? 'bg-destructive/10'
                    : badge.tone === 'new'
                      ? 'bg-primary/10'
                      : 'bg-muted'
                }`}
              >
                <Text
                  className={`text-[11px] font-semibold ${
                    badge.tone === 'hot'
                      ? 'text-destructive'
                      : badge.tone === 'new'
                        ? 'text-primary'
                        : 'text-muted-foreground'
                  }`}
                >
                  {badge.text}
                </Text>
              </View>
            ) : null}
          </View>
          {/*
            Wraps to a second line rather than truncating at one: the leading
            ordinal takes horizontal space away from the title, and the widget
            column is the narrowest surface a trend is shown in, so a long
            multi-word name would otherwise be cut mid-word. Two lines is the
            cap — beyond that a runaway name would push the whole list down.
          */}
          {symbol ? (
            <CashtagTitle
              entry={symbol}
              icon={cashtagIcon(symbol)}
              size={isLarge ? 16 : 14}
              className={titleClass}
            />
          ) : (
            <Text className={titleClass} numberOfLines={2}>
              {trend.displayName || trend.text}
            </Text>
          )}
          {symbol?.market ? (
            <Suspense fallback={<Skeleton.Text style={{ lineHeight: 16, width: 100 }} />}>
              <FaircoinTrendPrice />
            </Suspense>
          ) : null}
          {trend.description ? (
            <Text
              className={`text-muted-foreground ${isLarge ? 'text-[13px] mt-1' : 'text-[12px] mt-0.5'}`}
              numberOfLines={isLarge ? 2 : 1}
            >
              {trend.description}
            </Text>
          ) : null}
          {faces.length > 0 ? (
            <View className="mt-1.5 flex-row">
              <AccountAvatarGroup
                items={faces}
                size={TREND_FACE_SIZE}
                max={faces.length}
                variant={MEDIA_VARIANT_AVATAR}
              />
            </View>
          ) : null}
        </View>
        {series ? (
          <View className="items-end">
            <Sparkline
              data={series}
              width={50}
              height={24}
              shape="sharp"
              color={theme.colors.primary}
            />
          </View>
        ) : DirectionIcon ? (
          <View className="items-end">
            <DirectionIcon
              width={DIRECTION_ICON_SIZE}
              height={DIRECTION_ICON_SIZE}
              fill={theme.colors.textSecondary}
            />
          </View>
        ) : null}
      </View>
      {getMenuActions ? (
        <WidgetItemMenu label={ticker ?? trend.text} {...getMenuActions(trend)} />
      ) : null}
    </TouchableOpacity>
  );
});

/**
 * A compact row's placeholder, built from the row's own box model: the same
 * vertical padding and hairline, a label line as tall as the label row with its
 * badge (16) plus its 2px gap, a one-line title (16), and the 24px menu button.
 * A list of these is as tall as the list of trends that replaces it, so nothing
 * below it moves when they arrive (#1216 measured 76px for five rows).
 */
export function TrendItemRowSkeleton({ showBorder = false }: { showBorder?: boolean }) {
  return (
    <View
      className={`flex-row items-center justify-between py-1.5 ${showBorder ? 'border-border' : ''}`}
      style={showBorder ? styles.itemBorder : undefined}
    >
      <View className="flex-1 mr-2">
        {/* The gap is the label row's own `mb-0.5`; Skeleton.Text reads only its width and line height. */}
        <View className="mb-0.5">
          <Skeleton.Text style={{ lineHeight: 16, width: 120 }} />
        </View>
        <Skeleton.Text style={{ lineHeight: 16, width: 160 }} />
      </View>
      <View className="p-1">
        <Skeleton.Circle size={16} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  itemBorder: { borderBottomWidth: 0.5 },
  // Tabular figures keep the numerals in a column: without them "10" is wider
  // than "1" and every row below the tenth shifts sideways.
  ordinal: { fontVariant: ['tabular-nums'] },
});
