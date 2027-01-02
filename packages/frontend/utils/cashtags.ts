import type { CashtagDefinition } from '@mention/shared-types/cashtags';
import { OxyFaircoin } from '@oxy.so/bloom/icons/OxyFaircoin';

export {
  CASHTAG_REGISTRY,
  cashtagForAlias,
  cashtagForHashtag,
  cashtagForTrendTerm as cashtagTrendSymbol,
  cashtagSymbol,
  type CashtagDefinition,
} from '@mention/shared-types/cashtags';

/** Search is the symbol's page. Keep the searchable ticker in the address. */
export function cashtagSearchPath(entry: CashtagDefinition) {
  return `/search?q=${encodeURIComponent(`$${entry.symbol}`)}` as const;
}

/** The inline mark can wrap with the text. Storage and speech keep the ticker. */
export function cashtagMark(entry: CashtagDefinition) {
  return `${entry.sign ?? '$'}${entry.symbol}`;
}

export function cashtagIcon(entry: CashtagDefinition) {
  return entry.icon === 'faircoin' ? OxyFaircoin : undefined;
}
