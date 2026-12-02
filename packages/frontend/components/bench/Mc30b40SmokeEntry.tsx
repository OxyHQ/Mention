/**
 * Smoke screen for components batch 40 (#2480), `EXPO_PUBLIC_SMOKE=mc30b40`: the composer's
 * who-can-reply menu (`ReplySettingsMenu.bloom`) and the post menu's three submenus
 * (`PostMenuSubmenus.bloom`), for crash checks on a release build. A view that throws draws
 * `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/4`.
 * Smoke only, never merged.
 *
 * `ReplySettingsMenu` is drawn closed, in two forms, with its trigger. The submenus are menu
 * rows meant to sit inside an open menu, so each is drawn inside an open `DropdownMenuContent`
 * (a sheet over the screen on native), one at a time: each menu reports `mc30b40 opened <Name>`
 * once its rows are up, stays open for a moment, then closes and the next one opens.
 * `PostLaneSubmenu` reads the author's lanes from a query cache of the screen's own, filled
 * before it mounts.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@oxy.so/bloom/dropdown-menu';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { useAuth } from '@oxy.so/services/ui/client';
import type { HydratedPost, Lane } from '@mention/shared-types';

import { ReplySettingsMenu } from '@/components/Compose/ReplySettingsMenu.bloom';
import type { ReplyPermission } from '@/components/Compose/replyPermission';
import {
  PostLaneSubmenu,
  PostReplySettingsSubmenu,
  PostSourcesSubmenu,
} from '@/components/Feed/PostMenuSubmenus.bloom';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

import { ANA } from './batch1SmokeFixture';
import { post } from './batch4SmokeFixture';
import { Section, Variant, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 4;

/** How long each menu stays open: long enough to see on a device, nothing in a test. */
const OPEN_MS = process.env.NODE_ENV === 'test' ? 0 : 1500;

const SUBMENUS = ['PostSourcesSubmenu', 'PostReplySettingsSubmenu', 'PostLaneSubmenu'] as const;
type Submenu = (typeof SUBMENUS)[number];

const SOURCES = [
  { url: 'https://www.example.org/mc30b40-report', title: 'mc30b40 cited report' },
  { url: 'https://www.example.net/mc30b40-untitled' },
];

const LANES: Lane[] = [
  {
    id: 'mc30b40-lane-1',
    ownerId: ANA.id,
    name: 'mc30b40 dev notes',
    displayMode: 'tab',
    createdAt: '2026-11-30T12:00:00Z',
    updatedAt: '2026-11-30T12:00:00Z',
  },
  {
    id: 'mc30b40-lane-2',
    ownerId: ANA.id,
    name: 'mc30b40 travel',
    displayMode: 'mixed',
    createdAt: '2026-11-30T12:00:00Z',
    updatedAt: '2026-11-30T12:00:00Z',
  },
];

function settingsPost(): HydratedPost {
  const base = post('mc30b40-settings', ANA, 'mc30b40 post with reply settings');
  return {
    ...base,
    metadata: { ...base.metadata, replyPermission: ['nobody'], quotesDisabled: true },
  };
}

function lanePost(): HydratedPost {
  const base = post('mc30b40-lane', ANA, 'mc30b40 post on a lane');
  return { ...base, lane: { id: LANES[1].id, name: LANES[1].name, displayMode: 'mixed' } };
}

/** The screen's own cache: the viewer's lanes are already there. */
function seededClient(viewerId: string | undefined): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(viewerQueryKeys.ownedLanes(viewerId), LANES);
  return client;
}

/** Reports once the open menu's rows have mounted. */
function Opened({ name, onOpened }: { name: Submenu; onOpened: (name: Submenu) => void }) {
  useEffect(() => onOpened(name), [name, onOpened]);
  return null;
}

function OpenMenu({
  name,
  open,
  onOpened,
  onClose,
  children,
}: {
  name: Submenu;
  open: boolean;
  onOpened: (name: Submenu) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next: boolean) => {
        if (!next) onClose();
      }}
    >
      <DropdownMenuTrigger asChild label={name}>
        <Button>{`mc30b40 ${name} trigger`}</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent label={name}>
        {children}
        {open ? <Opened name={name} onOpened={onOpened} /> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Mc30b40SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const [client] = useState(() => seededClient(user?.id));
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [step, setStep] = useState(0);
  const [opened, setOpened] = useState<readonly Submenu[]>([]);
  const [replyPermission, setReplyPermission] = useState<ReplyPermission[]>(['anyone']);
  const [quotesDisabled, setQuotesDisabled] = useState(false);
  const [settings] = useState(settingsPost);
  const [onLane] = useState(lanePost);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  const onOpened = useCallback((name: Submenu) => {
    setOpened((previous) => (previous.includes(name) ? previous : [...previous, name]));
  }, []);

  // Each menu stays open a moment once its rows are up, then the next one opens.
  const current = SUBMENUS[step];
  useEffect(() => {
    if (current === undefined || !opened.includes(current)) return;
    const timer = setTimeout(() => setStep((previous) => previous + 1), OPEN_MS);
    return () => clearTimeout(timer);
  }, [current, opened]);

  const close = useCallback(() => setStep((previous) => previous + 1), []);
  const done = step >= SUBMENUS.length || failed.size > 0;

  if (hidden) return null;

  return (
    <View
      testID="mc30b40-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 40 smoke (mc30b40)</Text>

          <Section name="ReplySettingsMenu" onFail={onFail}>
            <Variant name="ReplySettingsMenu" label="anyone, quotes on" onFail={onFail}>
              {toElement(
                ReplySettingsMenu({
                  replyPermission,
                  onReplyPermissionChange: (next) => setReplyPermission([...next]),
                  quotesDisabled,
                  onQuotesDisabledChange: setQuotesDisabled,
                  children: Embed(<Button>mc30b40 reply settings trigger</Button>),
                }),
              )}
            </Variant>
            <Variant name="ReplySettingsMenu" label="nobody, quotes off" onFail={onFail}>
              {toElement(
                ReplySettingsMenu({
                  replyPermission: ['nobody'],
                  onReplyPermissionChange: () => undefined,
                  quotesDisabled: true,
                  onQuotesDisabledChange: () => undefined,
                  children: Embed(<Text>mc30b40 limited trigger</Text>),
                }),
              )}
            </Variant>
          </Section>

          <Section name="PostSourcesSubmenu" onFail={onFail}>
            <OpenMenu
              name="PostSourcesSubmenu"
              open={current === 'PostSourcesSubmenu'}
              onOpened={onOpened}
              onClose={close}
            >
              {toElement(PostSourcesSubmenu({ sources: SOURCES }))}
            </OpenMenu>
          </Section>

          <Section name="PostReplySettingsSubmenu" onFail={onFail}>
            <OpenMenu
              name="PostReplySettingsSubmenu"
              open={current === 'PostReplySettingsSubmenu'}
              onOpened={onOpened}
              onClose={close}
            >
              {toElement(PostReplySettingsSubmenu({ post: settings }))}
            </OpenMenu>
          </Section>

          <Section name="PostLaneSubmenu" onFail={onFail}>
            <OpenMenu
              name="PostLaneSubmenu"
              open={current === 'PostLaneSubmenu'}
              onOpened={onOpened}
              onClose={close}
            >
              {toElement(PostLaneSubmenu({ post: onLane }))}
            </OpenMenu>
          </Section>

          {opened.map((name) => (
            <Text key={name} style={smokeStyles.caption}>{`mc30b40 opened ${name}`}</Text>
          ))}

          {done ? (
            <Text testID="smoke-done" style={smokeStyles.caption}>
              {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
            </Text>
          ) : null}

          <Button testID="mc30b40-show-app" onPress={() => setHidden(true)}>
            mc30b40 show app
          </Button>
        </ScrollView>
      </QueryClientProvider>
    </View>
  );
}
