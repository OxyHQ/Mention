import { deviceFlag, useDeviceFlag } from './deviceFlag';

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

export function useFaircoinWidget() {
  return useDeviceFlag(quote);
}
export const setFaircoinWidget = quote.set;
export const restoreRailWidgets = quote.restore;
