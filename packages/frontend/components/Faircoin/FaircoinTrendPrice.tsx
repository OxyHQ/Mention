import { RollingText } from '@oxy.so/bloom/motion';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { useTheme } from '@oxy.so/bloom/theme';
import { useAuth } from '@oxy.so/services/ui/client';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import {
  cashtagIcon,
  cashtagSearchPath,
  cashtagSymbol,
  type CashtagDefinition,
} from '@/utils/cashtags';
import { BaseWidget } from '../widgets/BaseWidget';
import { formatters, priceUnit } from './formatMarket';
import { useMarket } from './useMarket';

export function useQuote(active = true) {
  const { i18n } = useTranslation();
  const { user } = useAuth();
  const query = useMarket(active);
  const unit = query.data
    ? priceUnit(query.data, user?.userPreferences?.displayCurrency)
    : undefined;
  const locale = i18n.language;
  const currency = unit?.currency ?? 'USD';
  const format = useMemo(() => formatters(locale, currency), [locale, currency]);
  return { query, unit, format, locale };
}

export function MarketName({
  symbol,
  icon: Icon,
}: {
  symbol: CashtagDefinition;
  icon: ReturnType<typeof cashtagIcon>;
}) {
  const { colors } = useTheme();
  return (
    <View className="flex-row items-center gap-2">
      {Icon ? <Icon width={26} height={26} fill={colors.text} /> : null}
      <View className="flex-1">
        <Text className="text-foreground text-lg font-bold">{symbol.name}</Text>
        <Text className="text-muted-foreground text-sm">
          {'$'}
          {symbol.symbol}
        </Text>
      </View>
    </View>
  );
}

type QuoteProps = {
  value: number;
  change: number | null;
  format: ReturnType<typeof formatters>;
  size: 'ticker' | 'detail' | 'widget';
  scrubbing?: boolean;
};

export function Quote({ value, change, format, size, scrubbing }: QuoteProps) {
  const { colors } = useTheme();
  const text = format.price(value);
  // Move only on a new live quote. Pointer movement must never animate digits.
  const [live, setLive] = useState({ value, down: false });
  if (!scrubbing && size !== 'ticker' && live.value !== value) {
    setLive({ value, down: value < live.value });
  }
  return (
    <View className="flex-row flex-wrap items-center gap-x-2">
      {scrubbing || size === 'ticker' ? (
        <Text style={styles[size]} className="text-foreground">
          {text}
        </Text>
      ) : (
        <RollingText
          mode="digits"
          direction={live.down ? 'down' : 'up'}
          value={text}
          style={[styles[size], { color: colors.text }]}
          accessibilityLabel={text}
        />
      )}
      {change != null && Number.isFinite(change) ? (
        <Text
          className={
            change < 0 ? 'text-destructive' : change > 0 ? 'text-success' : 'text-muted-foreground'
          }
          style={size === 'ticker' ? styles.ticker : styles.delta}
        >
          {format.change(change)}
        </Text>
      ) : null}
    </View>
  );
}

export default function FaircoinTrendPrice() {
  const { query, unit, format } = useQuote();
  if (!query.data || !unit)
    return query.isLoading ? <Skeleton.Text style={styles.loading} /> : null;
  return <Quote size="ticker" value={unit.value} change={query.data.change24h} format={format} />;
}

export function FaircoinPriceWidget() {
  const symbol = cashtagSymbol('FAIR');
  const { t } = useTranslation();
  const router = useRouter();
  const { query, unit, format } = useQuote();
  if (!symbol || (!query.data && query.isError)) return null;
  return (
    <BaseWidget divider>
      <Pressable
        testID="faircoin-widget"
        accessibilityRole="link"
        accessibilityLabel={t('settings.appearance.rail.faircoinPrice')}
        onPress={() => router.push(cashtagSearchPath(symbol))}
        className="gap-2 py-1"
      >
        <MarketName symbol={symbol} icon={cashtagIcon(symbol)} />
        {unit && query.data ? (
          <View className="gap-1">
            <Quote size="widget" value={unit.value} format={format} change={query.data.change24h} />
            <Text className="text-muted-foreground text-sm">
              {t('faircoin.marketCap', { amount: format.dollars(query.data.marketCapUsd) })}
            </Text>
          </View>
        ) : (
          <Skeleton.Text style={styles.loading} />
        )}
      </Pressable>
    </BaseWidget>
  );
}

const styles = StyleSheet.create({
  detail: { fontSize: 26, lineHeight: 34, fontWeight: '700', fontVariant: ['tabular-nums'] },
  widget: { fontSize: 19, lineHeight: 26, fontWeight: '700', fontVariant: ['tabular-nums'] },
  ticker: { fontSize: 13, lineHeight: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  delta: { fontSize: 14, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  loading: { width: 100, lineHeight: 18 },
});
