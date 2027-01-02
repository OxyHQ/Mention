import { useLayoutEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useRoute } from 'expo-router';
import type { RouteProp } from 'expo-router/react-navigation';
import { useTranslation } from 'react-i18next';
import { useIsMutating } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Chip } from '@oxy.so/bloom/chip';
import {
  useAccessibilityFocus,
  useIsRtl,
  useMeasuredSizeClass,
  usePrefersReducedMotion,
} from '@oxy.so/bloom/hooks';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { RiHashtag } from '@oxy.so/bloom/icons/RiHashtag';
import { RiUserAddFill } from '@oxy.so/bloom/icons/RiUserAddFill';
import {
  defineKeyframes,
  MotionView,
  MOTION,
  timingOf,
  type Keyframe,
  type Play,
} from '@oxy.so/bloom/motion';
import { useHardwareBack } from '@oxy.so/bloom/overlay/back';
import { PageFooter } from '@oxy.so/bloom/page-footer';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { Screen, ScreenScrollView, useScreenViewport } from '@oxy.so/bloom/screen';
import { useTheme } from '@oxy.so/bloom/theme';
import { Muted, Text } from '@oxy.so/bloom/typography';
import { WizardProgress } from '@oxy.so/bloom/wizard';
import { TopicPicker } from '@/components/interests/LazyTopicPicker';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { useTopicFollows } from '@/hooks/useTopicFollows';
import { useCompleteWelcome } from '@/hooks/useWelcome';
import { useIsFocused, useRouter, type Href } from '@/lib/navigation/router';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useWelcomePeople } from './useWelcomePeople';
import { WelcomeProfile } from './WelcomeProfile';
import { WelcomePeople } from './WelcomeStarterPacks';
import { WelcomeTopicProfiles } from './WelcomeTopicProfiles';
import { welcomeDestination } from './welcomeRoute';

type WelcomeRoute = RouteProp<{
  welcome: Partial<Record<'next' | 'preview' | 'mode', string | string[]>> | undefined;
}>;

function play(frames: Keyframe[], intent: 'enter' | 'pop'): Play {
  return {
    id: 1,
    keyframes: defineKeyframes(frames),
    timing: timingOf(MOTION[intent]),
    material: false,
    fill: 'none',
    onEnd: undefined,
  };
}

const arrival = (translateX: number) =>
  play(
    [
      { at: 0, translateX, opacity: 0 },
      { at: 1, translateX: 0, opacity: 1 },
    ],
    'enter',
  );
const fromRight = arrival(32);
const fromLeft = arrival(-32);
const pop = play(
  [
    { at: 0, scale: 0.4 },
    { at: 0.6, scale: 1.08 },
    { at: 1, scale: 1 },
  ],
  'pop',
);

function Heading({
  title,
  detail,
  compact,
  center,
  moveFocus,
}: {
  title: string;
  detail: string;
  compact: boolean;
  center: boolean;
  moveFocus: boolean;
}) {
  const target = useAccessibilityFocus<ComponentRef<typeof View>>(moveFocus);
  const viewport = useScreenViewport();
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (!moveFocus || entered.current) return;
    entered.current = true;
    if (Platform.OS === 'web') target.current?.focus();
    // The panel's scroll owner survives the keyed step. Reset that owner too
    // so the previous grid's offset cannot leave a new heading under the toolbar.
    viewport?.scrollTo({ y: 0, animated: false });
  }, [target, moveFocus, viewport]);

  return (
    <View
      ref={target}
      collapsable={false}
      tabIndex={Platform.OS === 'web' ? -1 : undefined}
      style={styles.heading}
    >
      <Text
        role="heading"
        aria-level={1}
        variant={compact ? 'title-1-bold' : 'display-3-bold'}
        style={center && styles.center}
      >
        {title}
      </Text>
      <Muted style={[!compact && styles.lead, center && styles.center]}>{detail}</Muted>
    </View>
  );
}

/** Keep the route's original query spelling. Expo's local-search hook
 * would decode the destination's own ampersands and fragments a second time. */
export function WelcomeScreen() {
  const { params } = useRoute<WelcomeRoute>();
  const panel = useOptionalPanelRouter();
  const args = panel?.params ?? params;
  const { user, isPrivateApiPending, canUsePrivateApi } = useAuth();
  if (isPrivateApiPending) return <SettingsSkeleton />;
  const preview =
    !user?.id ||
    !canUsePrivateApi ||
    (args?.preview !== undefined && args.preview !== '0' && args.preview !== 'false');
  const customize = args?.mode === 'feed';
  return (
    <Journey
      key={`${user?.id}:${preview}:${customize}`}
      preview={preview}
      customize={customize}
      destination={welcomeDestination(args?.next)}
    />
  );
}

function Journey({
  preview,
  customize,
  destination,
}: {
  preview: boolean;
  customize: boolean;
  destination: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const focused = useIsFocused();
  const { user } = useAuth();
  const { colors } = useTheme();
  const reduced = usePrefersReducedMotion();
  const rtl = useIsRtl();
  const { width, onLayout } = useMeasuredSizeClass([480]);
  const { capture, isMounted } = usePublicationContinuation();
  const complete = useCompleteWelcome();

  // Snapshot the plan once. Filling the last missing field in Oxy's editor
  // updates the live card without removing the step from under the reader.
  const [profile] = useState(
    () =>
      !customize &&
      !!user &&
      (!user.avatar?.trim() || !user.name?.displayName?.trim() || !user.bio?.trim()),
  );
  const keys = profile
    ? (['interests', 'people', 'profile'] as const)
    : (['interests', 'people'] as const);
  const steps = keys.map((key) => ({ key, title: t(`welcome.${key}.title`) }));
  const [position, setPosition] = useState({ index: 0, forward: true, moved: false });
  const { index, forward, moved } = position;
  const step = index < keys.length ? keys[index] : 'done';
  const done = step === 'done';
  const topics = useTopicFollows(preview);
  const people = useWelcomePeople(step === 'people', preview);
  const choosingProfile =
    useIsMutating({ mutationKey: [...viewerQueryKeys.all(user?.id), 'welcome-profile'] }) > 0;
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  const busy = saving || complete.isPending || choosingProfile || topics.saving;
  const back =
    index > 0 && !done
      ? () => {
          if (!busy) setPosition({ index: index - 1, forward: false, moved: true });
        }
      : undefined;
  useHardwareBack(focused ? back : undefined);

  const advance = async (leave: boolean) => {
    if (busy || lock.current || !focused) return;
    const current = preview ? isMounted : capture();
    if (!current) return;
    lock.current = true;
    try {
      if (step === 'people' && !preview && people.draft.length) {
        setSaving(true);
        await people.apply(current);
        if (!current()) return;
      }
      if (!leave && !done) setPosition({ index: index + 1, forward: true, moved: true });
      if (!done && (leave || index + 1 === keys.length) && !preview && !customize) {
        // Settle the shared settings cache before the next route's welcome gate runs.
        await complete.mutateAsync().catch(() => undefined);
        if (!current()) return;
      }
      if (leave || done) {
        router.replace(destination as Href);
        return;
      }
    } finally {
      if (isMounted()) {
        setSaving(false);
        lock.current = false;
      }
    }
  };

  const topicCount = topics.selected.size;
  const peopleCount = preview ? people.selected.size : people.followed.size;
  const topicLabel = t('welcome.done.topics', { count: topicCount });
  const summary =
    step === 'interests' && topicCount
      ? topicLabel
      : step === 'people' && people.draft.length
        ? t('welcome.people.selected', { count: people.draft.length })
        : '';
  const primary = done
    ? t(destination === '/' ? 'welcome.done.cta' : 'welcome.finish')
    : step === 'profile' || summary
      ? t('welcome.next')
      : t('welcome.skip');
  const title = done ? t('welcome.done.title') : steps[index].title;
  const detail = done ? t('welcome.done.body') : t(`welcome.${step}.description`);
  const peopleLabel = t('welcome.done.people', { count: peopleCount });

  return (
    <Screen
      bottomBarPlacement="overlay"
      header={
        <PageHeader
          presentation="bar"
          onBack={back ?? null}
          backLabel={t('welcome.back')}
          actions={
            <View style={styles.actions}>
              {preview && (
                <Chip size="sm" variant="outlined">
                  {t('welcome.preview')}
                </Chip>
              )}
              {!done && (
                <Button
                  appearance="subtle"
                  tone="neutral"
                  size="sm"
                  disabled={busy}
                  onPress={() => void advance(true)}
                >
                  {t('welcome.notNow')}
                </Button>
              )}
            </View>
          }
          accessory={
            <WizardProgress
              steps={steps}
              current={index}
              currentProgress={1}
              hideTitle
              style={styles.progress}
              accessibilityLabel={done ? title : undefined}
              formatStepCount={(position, total) => t('welcome.stepCount', { position, total })}
            />
          }
        />
      }
      bottomBar={
        <PageFooter scrim="always" contentContainerStyle={styles.column}>
          <View style={styles.actions}>
            {!done && (
              <Muted accessibilityLiveRegion="polite" numberOfLines={1} style={{ flex: 1 }}>
                {summary}
              </Muted>
            )}
            <Button
              size="lg"
              tone="neutral"
              inverted
              fullWidth={done}
              loading={saving || complete.isPending}
              disabled={busy}
              onPress={() => void advance(false)}
            >
              {primary}
            </Button>
          </View>
        </PageFooter>
      }
    >
      <ScreenScrollView key={step}>
        <MotionView
          onLayout={onLayout}
          style={[styles.column, done && styles.done]}
          play={!moved || reduced || done ? undefined : forward === rtl ? fromLeft : fromRight}
        >
          {done && (
            <MotionView
              play={reduced ? undefined : pop}
              accessible={false}
              style={[styles.mark, { backgroundColor: colors.primary }]}
            >
              <RiCheckLine width={44} height={44} fill={colors.primaryForeground} />
            </MotionView>
          )}
          <Heading
            title={title}
            detail={detail}
            center={done}
            compact={!width}
            moveFocus={moved && focused}
          />
          {step === 'interests' ? (
            <TopicPicker
              query=""
              choices={topics}
              profiles={(topic) => (
                <WelcomeTopicProfiles topic={topic} preview={preview} people={people} />
              )}
            />
          ) : step === 'people' ? (
            <WelcomePeople people={people} disabled={busy} />
          ) : step === 'profile' ? (
            <WelcomeProfile preview={preview} />
          ) : (
            <View style={styles.summary}>
              {topicCount > 0 && (
                <Chip size="xl" leadingIcon={RiHashtag}>
                  {topicLabel}
                </Chip>
              )}
              {peopleCount > 0 && (
                <Chip size="xl" leadingIcon={RiUserAddFill}>
                  {peopleLabel}
                </Chip>
              )}
            </View>
          )}
        </MotionView>
      </ScreenScrollView>
    </Screen>
  );
}

const column = { width: '100%', maxWidth: 600, alignSelf: 'center' } as const;
const styles = StyleSheet.create({
  column,
  progress: { ...column, gap: 8, paddingHorizontal: 4 },
  heading: { gap: 8, padding: 16 },
  lead: { fontSize: 16, lineHeight: 24 },
  center: { textAlign: 'center' },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  done: { alignItems: 'center', paddingVertical: 40, gap: 12 },
  mark: { width: 96, height: 96, borderRadius: 48, alignItems: 'center', justifyContent: 'center' },
  summary: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'center' },
});
