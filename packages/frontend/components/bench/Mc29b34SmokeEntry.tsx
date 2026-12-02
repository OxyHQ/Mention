/**
 * Smoke screen for components batch 34 (#2441), `EXPO_PUBLIC_SMOKE=mc29b34`: the shop's
 * per-collection observer (`FeaturedCollectionObserver.bloom`), which renders nothing and reports
 * one featured collection's pages to the shop, for crash checks on a release build. A view that
 * throws draws `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/1`.
 * Smoke only, never merged.
 *
 * The observer reads a query cache of the screen's own, filled before it mounts (no read reaches
 * the network). The screen draws `mc29b34 observed <n> items` once the observer reports the
 * collection's pages, then unmounts it and draws `mc29b34 released` once it reports the collection
 * gone, as the shop sees a shelf removed.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { FeaturedCollectionObserver } from '@/components/Commerce/FeaturedCollectionObserver.bloom';
import type { FeaturedCollectionSnapshot } from '@/components/Commerce/useFeaturedCollectionObserver';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

import { Section, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 1;

const SHELF = {
  viewerId: null,
  accountId: 'mc29b34-shop',
  storeId: 'mc29b34-store',
  collectionId: 'mc29b34-collection',
} as const;

/** The screen's own cache: the collection's first page is already there and stays fresh. */
function seededClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(
    viewerQueryKeys.commerceFeaturedProducts(
      SHELF.viewerId,
      SHELF.accountId,
      SHELF.storeId,
      SHELF.collectionId,
    ),
    {
      pages: [{ items: [{ id: 'mc29b34-item-1' }, { id: 'mc29b34-item-2' }], nextCursor: null }],
      pageParams: [undefined],
    },
  );
  return client;
}

export function Mc29b34SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [client] = useState(seededClient);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [mounted, setMounted] = useState(true);
  const [observed, setObserved] = useState<number | null>(null);
  const [released, setReleased] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  const onChange = useCallback((_identity: string, state?: FeaturedCollectionSnapshot) => {
    if (state === undefined) {
      setReleased(true);
      return;
    }
    const items = (state.data?.pages ?? []).reduce((count, page) => count + page.items.length, 0);
    if (items > 0) setObserved(items);
  }, []);

  // Once the pages are reported, take the shelf away, as the shop does.
  useEffect(() => {
    if (observed !== null) setMounted(false);
  }, [observed]);

  if (hidden) return null;

  return (
    <View
      testID="mc29b34-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 34 smoke (mc29b34)</Text>

          <Section name="FeaturedCollectionObserver" onFail={onFail}>
            {mounted ? toElement(FeaturedCollectionObserver({ ...SHELF, onChange })) : null}
            <Text style={smokeStyles.caption}>
              {observed === null ? 'mc29b34 waiting' : `mc29b34 observed ${observed} items`}
            </Text>
            {released ? <Text style={smokeStyles.caption}>mc29b34 released</Text> : null}
          </Section>

          {released || failed.size > 0 ? (
            <Text testID="smoke-done" style={smokeStyles.caption}>
              {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
            </Text>
          ) : null}

          <Button testID="mc29b34-show-app" onPress={() => setHidden(true)}>
            mc29b34 show app
          </Button>
        </ScrollView>
      </QueryClientProvider>
    </View>
  );
}
