/**
 * The mc7b18 smoke screen (`EXPO_PUBLIC_SMOKE=mc7b18`, mounted by `app/_layout.tsx`): the view
 * components batch 18 moves to `.bloom` that a phone draws, over the app, so a native tester can
 * check a release Hermes build for crashes without signing in. The mc6b17 screen is the pattern.
 *
 * - EventEditor opens as the composer opens it: a named event with a location and a description,
 *   the date picker, the typed time and an optional capacity. Closing it keeps the screen; the
 *   button below opens it again.
 * - RightBar is the wide-screen rail (hidden below 990 pt): no phone draws it, so it is not here.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/1`.
 * - Then `mc7b18 show app`: the composer's event attachment and an event's edit screen are the
 *   same view on the app.
 *
 * Smoke only; never merged.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// The view batch 18 moves to `.bloom` that a phone draws.
import { EventEditor } from '@/components/Compose/EventEditor.bloom';

import { Section, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 1;

const EVENT_DATE = new Date(2026, 11, 24, 19, 30).toISOString();

export function Mc7b18SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(true);
  const [name, setName] = useState('mc7b18 Launch party');
  const [date, setDate] = useState(EVENT_DATE);
  const [location, setLocation] = useState('mc7b18 Berlin');
  const [description, setDescription] = useState('mc7b18 Bring cake');
  const [capacity, setCapacity] = useState('40');

  const onFail = useCallback((view: string) => {
    const failedName = failedView(view);
    setFailed((previous) =>
      previous.has(failedName) ? previous : new Set(previous).add(failedName),
    );
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc7b18-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 48,
        }}
      >
        <Text style={smokeStyles.title}>Mention components batch 18 smoke (mc7b18)</Text>

        <Section name="EventEditor" onFail={onFail} height={120}>
          {toElement(
            EventEditor({
              visible: open,
              name,
              date,
              location,
              description,
              capacity,
              onCapacityChange: setCapacity,
              onNameChange: setName,
              onDateChange: setDate,
              onLocationChange: setLocation,
              onDescriptionChange: setDescription,
              onSave: () => setOpen(false),
              onClose: () => setOpen(false),
            }),
          )}
        </Section>

        <Text testID="smoke-done" style={smokeStyles.caption}>
          {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
        </Text>

        <Button testID="mc7b18-open-editor" onPress={() => setOpen(true)}>
          mc7b18 open editor
        </Button>
        <Button testID="mc7b18-show-app" onPress={() => setHidden(true)}>
          mc7b18 show app
        </Button>
      </ScrollView>
    </View>
  );
}
