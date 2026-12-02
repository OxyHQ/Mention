/**
 * Smoke screen for components batch 35 (#2442), `EXPO_PUBLIC_SMOKE=mc26b35`: search's post filter
 * chips (`PostSearchFilterChips.bloom`) and the follow control of a person from another network
 * (`ExternalActorFollowButton.bloom`), alone and in the engagement list's row that draws it
 * (`OriginPersonRow.bloom`), signed in with sample data, for crash checks on a release build.
 * Nothing is fetched until a follow is pressed, and the people here have no avatar URL. A view
 * that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 * `smoke:done <drawn>/4`. Smoke only, never merged.
 *
 * - PostSearchFilterChips: the three chips, none on and with "past week" on; pressing one toggles
 *   it here (local state only).
 * - ExternalActorFollowButton: signed in, a person not yet followed (Bloom's follow button).
 * - ExternalActorFollowButtonSignedOut: signed out it draws nothing, as every people row.
 * - OriginPersonRow: the listed person's card with the follow control as its accessory.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';
import type { PostOriginPerson } from '@mention/shared-types';

import { OriginPersonRow } from '@/components/Post/OriginPersonRow.bloom';
import { ExternalActorFollowButton } from '@/components/search/ExternalActorFollowButton.bloom';
import { PostSearchFilterChips } from '@/components/search/PostSearchFilterChips.bloom';
import type { ExternalActorResolution } from '@/services/feedService';
import { NO_POST_SEARCH_FILTERS, type PostSearchFilters } from '@/utils/postSearchFilters';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import {
  Section,
  SignInProbe,
  SmokeOxy,
  SmokeSignedIn,
  SmokeSignedOut,
  Variant,
  failedView,
  smokeStyles,
} from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 4;

/** Someone on another network that Oxy has not minted an account for yet. */
const ACTOR: ExternalActorResolution = {
  network: 'activitypub',
  externalId: 'https://mc26b35.invalid/users/rosa',
  handle: 'rosa@mc26b35.invalid',
  displayName: 'mc26b35 Rosa',
  followed: false,
};

const PERSON: PostOriginPerson = {
  key: 'https://mc26b35.invalid/users/teo',
  handle: 'teo@mc26b35.invalid',
  resolve: 'teo@mc26b35.invalid',
  displayName: 'mc26b35 Teo',
};

const noop = () => undefined;

function Chips({ initial }: { initial: PostSearchFilters }) {
  const [filters, setFilters] = useState(initial);
  return toElement(PostSearchFilterChips({ filters, onChange: setFilters }));
}

export function Mc26b35SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc26b35-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
          {/* Every view sits on a route of its own: no press here moves the app. */}
          <SmokeRoute pathname="/smoke">
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 35 smoke (mc26b35)</Text>

              <Section name="PostSearchFilterChips" onFail={onFail}>
                <Variant name="PostSearchFilterChips" label="none on" onFail={onFail}>
                  <Chips initial={NO_POST_SEARCH_FILTERS} />
                </Variant>
                <Variant name="PostSearchFilterChips" label="past week on" onFail={onFail}>
                  <Chips initial={{ ...NO_POST_SEARCH_FILTERS, pastWeek: true }} />
                </Variant>
              </Section>

              <Section name="ExternalActorFollowButton" onFail={onFail}>
                <SmokeSignedIn viewer={SMOKE_VIEWER}>
                  <SignInProbe viewer={SMOKE_VIEWER} />
                  {toElement(ExternalActorFollowButton({ actor: ACTOR }))}
                </SmokeSignedIn>
              </Section>

              <Section name="ExternalActorFollowButtonSignedOut" onFail={onFail}>
                <SmokeSignedOut>
                  {toElement(ExternalActorFollowButton({ actor: ACTOR }))}
                </SmokeSignedOut>
              </Section>

              <Section name="OriginPersonRow" onFail={onFail}>
                <SmokeSignedIn viewer={SMOKE_VIEWER}>
                  {toElement(OriginPersonRow({ person: PERSON, onResolved: noop, onOpen: noop }))}
                </SmokeSignedIn>
              </Section>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc26b35-show-app" onPress={() => setHidden(true)}>
                mc26b35 show app
              </Button>
            </ScrollView>
          </SmokeRoute>
        </SmokeOxy>
      </QueryClientProvider>
    </View>
  );
}
