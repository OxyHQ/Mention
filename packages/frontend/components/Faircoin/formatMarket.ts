import type { FaircoinHistory, FaircoinMarket } from '@mention/shared-types';
import type { PricePoint } from '@oxy.so/bloom/chart-cards/price';

/** EUR is optional. Do not label a USD quote as EUR if the rate is missing. */
export function priceUnit(market: FaircoinMarket, display?: string) {
  const eur = market.price.EUR;
  if (
    display === 'EUR' &&
    eur !== null &&
    Number.isFinite(eur) &&
    eur > 0 &&
    market.price.USD > 0
  ) {
    return { currency: 'EUR', value: eur, rate: eur / market.price.USD };
  }
  return { currency: 'USD', value: market.price.USD, rate: 1 };
}

export function formatters(locale: string, currency: string) {
  const price = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: 2,
  });
  const dollars = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 2,
  });
  const units = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 });
  return {
    price: price.format,
    change: (value: number) => percent.format(value / 100),
    dollars: (value: number | null) =>
      value == null || !Number.isFinite(value) ? '—' : dollars.format(value),
    supply: (value: number | null) =>
      value == null || !Number.isFinite(value) ? '—' : `⊜${units.format(value)}`,
  };
}

export function pricePoints(
  history: FaircoinHistory | undefined,
  market: FaircoinMarket,
  rate: number,
  locale: string,
): PricePoint[] {
  if (!history?.points.length) return [];
  const label = new Intl.DateTimeFormat(
    locale,
    history.range === '1d'
      ? { hour: 'numeric', minute: '2-digit' }
      : { day: 'numeric', month: 'short', year: history.range === 'all' ? 'numeric' : undefined },
  );
  const points: PricePoint[] = [];
  let last = -Infinity;
  for (const point of history.points) {
    const time = Date.parse(point.at);
    if (!Number.isFinite(time) || time <= last || !Number.isFinite(point.usd) || point.usd < 0)
      continue;
    points.push({ label: label.format(time), value: point.usd * rate, volume: point.volumeUsd });
    last = time;
  }
  const liveTime = Date.parse(market.updatedAt);
  const value = market.price.USD * rate;
  if (points.length && liveTime > last && points.at(-1)?.value !== value) {
    points.push({ label: label.format(liveTime), value });
  }
  return points;
}

export function sinceStart(value: number, start: number) {
  return start > 0 ? ((value - start) / start) * 100 : null;
}
