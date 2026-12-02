/**
 * Smoke screen for components batch 37 (#2469), `EXPO_PUBLIC_SMOKE=mc26b37`: Mention's trust badge
 * (`MentionTrustBadge.bloom`) in the forms its callers draw, the Mention+ gold check, the name
 * badge that wears it, for crash checks on a release build. The batch's other view, the post
 * screen's reply footer (`PostReplyFooter.bloom`), needs the app's tab pager, which this overlay
 * sits outside: it is checked on the real post screen (tap "mc26b37 show app", open a post). The reputation checks are seeded: nothing
 * is fetched. A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 * `smoke:done <drawn>/3`. Smoke only, never merged.
 *
 * - MentionTrustBadge: a score ring (72), a full score with no account, a full score on an account
 *   that is not gold (the ring stays), and on a gold account (the gold check replaces it).
 * - GoldCheck: the gold check at the small and large sizes.
 * - AccountTrustBadge: the name badge on a gold account and on a plain full score.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { AccountTrustBadge } from '@/components/AccountBadge';
import { GoldCheck, MentionTrustBadge } from '@/components/MentionTrustBadge.bloom';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';

import { createBatch4SmokeQueryClient } from './batch4SmokeFixture';
import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const GOLD_ACCOUNT = 'mc26b37-gold';
const PLAIN_ACCOUNT = 'mc26b37-plain';

/** Batch 4's client, plus the reputation check of the two sample accounts. */
function createBatch37SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(publicQueryKeys.reputationCheck(GOLD_ACCOUNT), { enabled: true, gold: true });
  client.setQueryData(publicQueryKeys.reputationCheck(PLAIN_ACCOUNT), {
    enabled: false,
    gold: false,
  });
  return client;
}

const noop = () => undefined;

export function Mc26b37SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [client] = useState(createBatch37SmokeQueryClient);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc26b37-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        {/* Every view sits on a route of its own: no press here moves the app. */}
        <SmokeRoute pathname="/smoke">
          <ScrollView
            contentContainerStyle={{
              paddingTop: insets.top + 12,
              paddingBottom: insets.bottom + 48,
            }}
          >
            <Text style={smokeStyles.title}>Mention components batch 37 smoke (mc26b37)</Text>

            <Section name="MentionTrustBadge" onFail={onFail}>
              <Variant name="MentionTrustBadge" label="score 72" onFail={onFail}>
                {toElement(MentionTrustBadge({ score: 72, onPress: noop }))}
              </Variant>
              <Variant name="MentionTrustBadge" label="score 100, no account" onFail={onFail}>
                {toElement(MentionTrustBadge({ score: 100, size: 'lg' }))}
              </Variant>
              <Variant name="MentionTrustBadge" label="score 100, not gold" onFail={onFail}>
                {toElement(MentionTrustBadge({ score: 100, accountId: PLAIN_ACCOUNT }))}
              </Variant>
              <Variant name="MentionTrustBadge" label="score 100, gold" onFail={onFail}>
                {toElement(MentionTrustBadge({ score: 100, accountId: GOLD_ACCOUNT, size: 'sm' }))}
              </Variant>
            </Section>

            <Section name="GoldCheck" onFail={onFail}>
              <View style={styles.row}>
                {toElement(GoldCheck({ size: 'sm' }))}
                {toElement(GoldCheck({ size: 'lg' }))}
              </View>
            </Section>

            <Section name="AccountTrustBadge" onFail={onFail}>
              <View style={styles.row}>
                <AccountTrustBadge score={100} accountId={GOLD_ACCOUNT} size={16} />
                <AccountTrustBadge score={100} accountId={PLAIN_ACCOUNT} size={22} />
                <AccountTrustBadge score={40} />
              </View>
            </Section>

            <Text testID="smoke-done" style={smokeStyles.caption}>
              {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
            </Text>

            <Button testID="mc26b37-show-app" onPress={() => setHidden(true)}>
              mc26b37 show app
            </Button>
          </ScrollView>
        </SmokeRoute>
      </QueryClientProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
