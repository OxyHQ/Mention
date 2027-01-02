// Use one deferred entry for the quote, ticker and detail. A direct import
// of the ticker from two routes would put the market in Metro's startup chunk.
export { default, FaircoinPriceWidget } from './FaircoinTrendPrice';
export { default as FaircoinMarketHeader } from './FaircoinMarketHeader';
