/**
 * FairCoin's market, as `GET /api/faircoin/market` answers it (`{ market }`): the `$FAIR` page's header and the
 * right rail's price widget. Read by the backend from the FairCoin Explorer and kept a minute; a client never asks
 * the Explorer.
 */
export interface FaircoinMarket {
  /** The ticker, `FAIR`. */
  symbol: string;
  /** `FairCoin`. */
  name: string;
  /** One FAIR in each display currency an Oxy account can choose: USD always, EUR while the ECB's rate is fresh. */
  price: FaircoinPrice;
  /** The price's change over 24 hours, in percent (`-3.25` is 3.25 % down); `null` when the Explorer has none. */
  change24h: number | null;
  /** US dollars. The Explorer's own, else the price times the circulating supply. */
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  liquidityUsd: number | null;
  /** Whole FAIR. */
  circulatingSupply: number | null;
  totalSupply: number | null;
  blockHeight: number | null;
  masternodeCount: number | null;
  /** When the Explorer last priced FAIR (ISO 8601). */
  updatedAt: string;
}

/** One FAIR's price per display currency. */
export interface FaircoinPrice {
  USD: number;
  EUR: number | null;
}

/** `GET /api/faircoin/market`'s body. */
export interface FaircoinMarketResponse {
  market: FaircoinMarket;
}

/** A span of FAIR's price history: a day, a week, a month, a year, or everything the Explorer has. */
export type FaircoinHistoryRange = '1d' | '1w' | '1m' | '1y' | 'all';

/** One point of FAIR's price history. */
export interface FaircoinHistoryPoint {
  /** When (ISO 8601). */
  at: string;
  /** One FAIR in US dollars. */
  usd: number;
  /** US dollars traded in the point's bucket; `null` while no source has it (the Explorer has none yet). */
  volumeUsd: number | null;
}

/**
 * FAIR's price over a range, as `GET /api/faircoin/market/history?range=` answers it (`{ history }`): the `$FAIR`
 * page's chart. Read by the backend from the FairCoin Explorer (and, for a day, its own samples of the market),
 * oldest first, at most a couple of hundred points, its last the market's current price.
 */
export interface FaircoinHistory {
  /** The range asked for (`1d`, `1w`, `1m`, `1y`, `all`). */
  range: string;
  points: FaircoinHistoryPoint[];
  /** Whether any point has a volume: the chart draws volume bars only then. */
  hasVolume: boolean;
  /** The last point's time (ISO 8601). */
  updatedAt: string;
}

/** `GET /api/faircoin/market/history`'s body. */
export interface FaircoinHistoryResponse {
  history: FaircoinHistory;
}
