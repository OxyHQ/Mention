import type { FaircoinHistoryRange, FaircoinMarket } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from '@/lib/navigation/router';
import { cashtagIcon, type CashtagDefinition } from '@/utils/cashtags';
import { openExternalLink } from '@/utils/openExternalLink';
import { MarketName, Quote, useQuote } from './FaircoinTrendPrice';
import { pricePoints, sinceStart, type formatters } from './formatMarket';
import { usePriceHistory } from './useMarket';

const PriceChart = lazy(() =>
  import('@oxy.so/bloom/chart-cards/price').then(({ PriceChart }) => ({ default: PriceChart })),
);

const BUY_URL = 'https://wallet.fairco.in/buy/quote';
const RANGES = [
  ['1d', 'day'],
  ['1w', 'week'],
  ['1m', 'month'],
  ['1y', 'year'],
  ['all', 'all'],
] as const;

// Fixed handoffs. No account details, amount or transaction leave Mention.
async function openWallet() {
  for (const url of ['fairwallet://buy/quote', 'peable://']) {
    try {
      await Linking.openURL(url);
      return;
    } catch {
      // Missing handlers are expected on devices without a wallet.
    }
  }
  await openExternalLink(BUY_URL);
}

function Figures({
  market,
  format,
}: {
  market: FaircoinMarket;
  format: ReturnType<typeof formatters>;
}) {
  const { t } = useTranslation();
  return (
    <View className="flex-row flex-wrap gap-3" testID="faircoin-figures">
      {[
        ['marketCapLabel', format.dollars(market.marketCapUsd)],
        ['supply', format.supply(market.circulatingSupply)],
        ['liquidity', format.dollars(market.liquidityUsd)],
        ['volume24h', format.dollars(market.volume24hUsd)],
      ].map(([key, value]) => (
        <View key={key} style={styles.figure} className="gap-0.5">
          <Text className="text-muted-foreground text-sm">{t(`faircoin.${key}`)}</Text>
          <Text className="text-foreground text-base font-semibold">{value}</Text>
        </View>
      ))}
    </View>
  );
}

export default function FaircoinMarketHeader({ symbol }: { symbol: CashtagDefinition }) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const { query, unit, format, locale } = useQuote(focused);
  const market = query.data;
  const [range, setRange] = useState<FaircoinHistoryRange>('1d');
  const [index, setIndex] = useState<number | null>(null);
  const history = usePriceHistory(range, focused);
  const rate = unit?.rate ?? 1;
  const points = useMemo(
    () => (market ? pricePoints(history.data, market, rate, locale) : []),
    [history.data, market, rate, locale],
  );
  const selected = index === null ? undefined : points[index];
  const ranges = useMemo(
    () => RANGES.map(([id, name]) => ({ id, label: t(`faircoin.range.${name}`) })),
    [t],
  );
  const updated = useMemo(
    () =>
      market &&
      new Intl.DateTimeFormat(locale, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(Date.parse(market.updatedAt)),
    [locale, market],
  );

  return (
    <View className="px-4 py-4 gap-4 border-b border-border" testID="faircoin-market">
      <MarketName symbol={symbol} icon={cashtagIcon(symbol)} />
      {market && unit ? (
        <>
          <Quote
            size="detail"
            value={selected?.value ?? unit.value}
            format={format}
            change={selected ? sinceStart(selected.value, points[0].value) : market.change24h}
            scrubbing={!!selected}
          />
          <Suspense
            fallback={
              <Skeleton.Region>
                <Skeleton.Box style={styles.chart} />
              </Skeleton.Region>
            }
          >
            <PriceChart
              points={points}
              ranges={ranges}
              range={range}
              onRangeChange={(id) => {
                const next = RANGES.find(([key]) => key === id);
                if (!next) return;
                setIndex(null);
                setRange(next[0]);
              }}
              activeIndex={index}
              onActiveIndexChange={setIndex}
              format={format.price}
              loading={history.isLoading}
              accessibilityLabel={t('faircoin.chartLabel')}
              testID="faircoin-history"
            />
          </Suspense>
          {history.isError && !history.data ? (
            <Button size="sm" appearance="outline" onPress={() => void history.refetch()}>
              {t('common.retry')}
            </Button>
          ) : null}
          <Button
            fullWidth
            appearance="solid"
            tone="neutral"
            size="lg"
            {...(Platform.OS === 'web'
              ? { href: BUY_URL, target: '_blank' as const }
              : { onPress: openWallet })}
          >
            {t('faircoin.getFair')}
          </Button>
          <Figures market={market} format={format} />
          <Text className="text-xs text-muted-foreground">
            {t('faircoin.source')} · {updated}
          </Text>
        </>
      ) : query.isError ? (
        <Button size="sm" appearance="outline" onPress={() => void query.refetch()}>
          {t('common.retry')}
        </Button>
      ) : (
        <Skeleton.Region>
          <Skeleton.Text style={styles.price} />
          <Skeleton.Box style={styles.chart} />
          <Skeleton.Text style={styles.caption} />
        </Skeleton.Region>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  figure: { flexGrow: 1, flexBasis: 136, maxWidth: '100%', justifyContent: 'space-between' },
  price: { width: 154, lineHeight: 34 },
  chart: { height: 278, marginVertical: 16 },
  caption: { width: '60%', lineHeight: 22 },
});
