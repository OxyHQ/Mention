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
