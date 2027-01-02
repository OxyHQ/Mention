import { deviceFlag } from './deviceFlag';

// Preserve the previous Mention record, including devices opted out by default.
const quote = deviceFlag(
  'bloom.kv:mention.rail:record',
  (value) =>
    !!value &&
    typeof value === 'object' &&
    'faircoinPrice' in value &&
    value.faircoinPrice === true,
  (faircoinPrice) => ({ faircoinPrice }),
);

export const useFaircoinWidget = quote.useValue;
export const setFaircoinWidget = quote.set;
export const restoreRailWidgets = quote.restore;
