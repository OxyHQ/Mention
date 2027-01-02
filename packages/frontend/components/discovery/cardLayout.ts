import { createTokenStyles } from '@oxy.so/bloom/theme';
import { StyleSheet } from 'react-native';

/** Card surface (default) vs. flush full-width feed row (result lists). */
export const useFeedCardStyles = createTokenStyles((t) => ({
  card: { width: '100%', padding: 16, gap: 8, borderRadius: 12, backgroundColor: t.card },
  row: {
    width: '100%',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 4,
    borderBottomWidth: 1,
    borderColor: t.border,
  },
}));

// Use the same card measurements while the code or data is in flight.
export const packStyles = StyleSheet.create({
  outer: {
    width: '100%',
    padding: 16,
    gap: 10,
  },
});
