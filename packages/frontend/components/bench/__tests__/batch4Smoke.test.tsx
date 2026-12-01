/**
 * The batch 4 smoke screen draws all 28 views: 28 `smoke:<Name>` captions, no `smoke:FAIL`, and
 * `smoke:done 28/28`, without reading the network.
 *
 * Run twice: as Jest's Node has it, and with `Intl.PluralRules` deleted, as release Hermes has it
 * (the stdlib's own plural rules).
 *
 * Batch 3's test is the pattern (`batch3Smoke.test.tsx`): under Jest the SDK's client entry is its
 * CommonJS build, so the app's providers above the screen are stood in for (a signed-out Oxy
 * runtime, a services object that records any call, a fetch that refuses). The `.bloom` views,
 * their Mention hooks and Expo Router's own preview mode (`SmokeRoute`) are real; the feed's post
 * row and the SDK's follow buttons and hooks are stand-ins (see the mocks).
 */
import 'react-native-gesture-handler/jestSetup';
import path from 'node:path';

const SERVICES_UI = path.join(
  __dirname,
  '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui',
);

// The SDK's CommonJS build requires these subpaths of `@oxy.so/core`, whose `react-native`
// condition (Jest's under jest-expo) is ESM; the app's config maps only the root and `/logger`.
for (const subpath of ['session', 'host', 'crypto', 'civic', 'inference']) {
  jest.doMock(`@oxy.so/core/${subpath}`, () =>
    jest.requireActual(
      path.join(__dirname, `../../../../../node_modules/@oxy.so/core/dist/cjs/${subpath}/index.js`),
    ),
  );
}

jest.mock('../smokeRuntimeHandle', () => {
  const nodePath = require('node:path');
  const ui = nodePath.join(
    __dirname,
    '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui',
  );
  return {
    ...require(nodePath.join(ui, 'runtime/runtimeContext.js')),
    ...require(nodePath.join(ui, 'context/oxyRuntimeContext.js')),
  };
});

// Leaves with no host here (native modules).
jest.mock('react-native-keyboard-controller', () => ({
  KeyboardProvider: ({ children }: { children: unknown }) => children,
  KeyboardAvoidingView: ({ children }: { children: unknown }) => children,
  KeyboardAwareScrollView: ({ children }: { children: unknown }) => children,
  useKeyboardHandler: () => undefined,
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
// The feed's post row (DraftPreview's body, not a batch 1 view) reaches the whole feed stack;
// here it draws the post's text. On a device the screen draws the real one.
jest.mock('@/components/Feed/PostItem', () => {
  const { Text } = jest.requireActual('react-native');
  const react = jest.requireActual('react');
  return {
    __esModule: true,
    default: ({ post }: { post: { content?: { text?: string } } }) =>
      react.createElement(Text, null, post.content?.text ?? ''),
  };
});
// FlashList ships ESM only; here it is a plain list that draws every row it is given. A class,
// so Reanimated's animated wrapper finds its host view as it does the real one's.
jest.mock('@shopify/flash-list', () => {
  const react = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const slot = (value: unknown) =>
    typeof value === 'function' ? react.createElement(value as never) : (value ?? null);
  interface MockFlashListProps {
    data?: readonly unknown[] | null;
    renderItem: (info: { item: unknown; index: number }) => unknown;
    keyExtractor?: (item: unknown, index: number) => string;
    ListHeaderComponent?: unknown;
    ListEmptyComponent?: unknown;
    ListFooterComponent?: unknown;
  }
  class FlashList extends react.Component<MockFlashListProps> {
    scrollToOffset() {}
    scrollToIndex() {}
    scrollToEnd() {}
    prepareForLayoutAnimationRender() {}
    render() {
      const { data, renderItem, keyExtractor }: MockFlashListProps = this.props;
      const rows: readonly unknown[] = data ?? [];
      return react.createElement(
        View,
        null,
        slot(this.props.ListHeaderComponent),
        rows.length === 0
          ? slot(this.props.ListEmptyComponent)
          : rows.map((item: unknown, index: number) =>
              react.createElement(
                View,
                { key: keyExtractor?.(item, index) ?? String(index) },
                renderItem({ item, index }),
              ),
            ),
        slot(this.props.ListFooterComponent),
      );
    }
  }
  return { __esModule: true, FlashList };
});
// Metro hands a bundled image over as its asset id; Jest's transformer, as an object Bloom's avatar
// refuses. The default avatar (ChannelHeader's, with no photo) as the number a bundle has, and the
// registry describing it (`jest.setup.ts`'s forwarding stub recurses into itself under RN 0.88).
jest.mock('@/assets/images/default-avatar.jpg', () => 1);
require('react-native').AssetRegistry.getAssetByID = () => ({
  __packager_asset: true,
  httpServerLocation: '/assets/images',
  width: 400,
  height: 400,
  scales: [1],
  hash: 'smoke',
  name: 'default-avatar',
  type: 'jpg',
});
jest.mock('@oxy.so/services/ui/one-video', () => ({ OxyOneVideo: () => null }));
jest.mock('@gemies/sdk/avatar', () => ({ GemieAvatarIcon: () => null }));

// The SDK's client entry loads the whole SDK, much of it ESM with no host here. The screen gets
// the pieces it reads: the REAL `useAuth` and `useOxy` (so the stand-in sign-in is exercised as
// the app runs it) and the real follow rules; the follow and supervision hooks, which read the
// signed-out app's own context in the app, as inert stand-ins; the buttons as plain views.
jest.mock('@oxy.so/services/ui/client', () => {
  const nodePath = require('node:path');
  const ui = nodePath.join(
    __dirname,
    '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui',
  );
  const { View, Text } = jest.requireActual('react-native');
  const react = jest.requireActual('react');
  const context = require(nodePath.join(ui, 'context/oxyRuntimeContext.js'));
  return {
    ...require('@/test-support/oxyUsers').oxyUsers,
    useAuth: require(nodePath.join(ui, 'hooks/useAuth.js')).useAuth,
    // The real read: `SmokeOxy` answers the `oxyServices` call it makes.
    useUserByUsername: require(nodePath.join(ui, 'hooks/queries/useAccountQueries.js'))
      .useUserByUsername,
    useOxy: context.useOxy,
    // The appearance page's theme controls: the SDK's own hook, over the stand-in runtime.
    useAccountThemeControls: require(nodePath.join(ui, 'hooks/useAccountTheme.js'))
      .useAccountThemeControls,
    useOptionalOxy: context.useOptionalOxy,
    resolveFollowPrimaryAction: require(nodePath.join(ui, 'components/followRules.js'))
      .resolveFollowPrimaryAction,
    OxyAuthPrompt: ({ label }: { label: string }) => react.createElement(Text, null, label),
    OxySignInButton: () => react.createElement(View, { testID: 'oxy-sign-in-button' }),
    // Nothing to resolve: no account here has an avatar file.
    useFileDownloadUrl: () => ({ url: null, loading: false, error: null }),
    FollowButton: () => react.createElement(View, { testID: 'follow-button' }),
    useFollow: () => ({ setFollowStatusForUser: () => undefined }),
    useFollowTarget: () => ({
      isFollowing: false,
      isPending: false,
      status: { applicationMode: 'inherit', globalState: 'none', effectiveState: 'not_following' },
      follow: async () => false,
      unfollow: async () => false,
      enableHere: async () => false,
    }),
    useSupervision: () => ({
      value: undefined,
      status: 'success',
      isFetching: false,
      updatedAt: 0,
      refresh: async () => undefined,
    }),
  };
});

// Expo Router is real: the screen draws each route in its preview mode (`SmokeRoute`).

jest.mock('@/context/MentionSettingsContext', () => ({
  ...jest.requireActual('@/context/MentionSettingsContext'),
  useSettingsBack: () => () => undefined,
  useSettingsRouter: () => ({ push: jest.fn(), back: jest.fn() }),
}));

/** Every call the screen makes to the network, by any route. */
const network: string[] = [];

/** An object whose every member, at any depth, records the call and refuses it. */
function recordingServices(prefix: string): unknown {
  const call = (...args: unknown[]) => {
    network.push(`${prefix}(${args.length})`);
    return Promise.reject(new Error(`smoke test: no network (${prefix})`));
  };
  return new Proxy(call, {
    get(_target, key) {
      if (key === 'then') return undefined;
      if (prefix === 'oxyServices' && key === 'session') {
        return { userId: null, onChange: () => () => undefined };
      }
      return recordingServices(`${prefix}.${String(key)}`);
    },
  });
}

const SIGNED_OUT = {
  status: 'signed_out',
  device: null,
  deviceState: null,
  activeContext: null,
  principal: null,
  account: null,
  tokenStatus: 'none',
  authResolved: true,
  isLoading: false,
  tokenReady: false,
  hasAccessToken: false,
  error: null,
};

function signedOutRuntime() {
  return {
    getSnapshot: () => SIGNED_OUT,
    subscribe: () => () => undefined,
    getAccountSessionRevision: () => 0,
    getAccountSessionIdentity: () => ({ accountId: null, sessionId: null, revision: 0 }),
  };
}

function textOf(node: unknown): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  const element = node as { children?: unknown[] | null };
  return textOf(element.children ?? []);
}

interface Drawn {
  texts: string[];
  errors: string[];
}

/**
 * Draws the screen. The modules load on the first draw (after the mocks above), and the stdlib
 * reads `Intl.PluralRules` when it draws a string, so a run sees the engine it is given.
 */
async function drawSmokeScreen(): Promise<Drawn> {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { PortalProvider, PortalOutlet } = require('@oxy.so/bloom/portal');
  const { DataProvider, Store } = require('@oxy.so/bloom-data');
  const { ScrollRestorationProvider } = require('@oxy.so/bloom/scroll');
  const { expoRouterScrollAdapter } = require('@oxy.so/bloom/scroll/expo-router');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { GestureHandlerRootView } = require('react-native-gesture-handler');
  const { OxyRuntimeHandleProvider } = require(path.join(SERVICES_UI, 'runtime/runtimeContext.js'));
  const { OxyRuntimeContext, OxyAuthActionsContext } = require(
    path.join(SERVICES_UI, 'context/oxyRuntimeContext.js'),
  );
  const { Batch4SmokeEntry } =
    require('../Batch4SmokeEntry') as typeof import('../Batch4SmokeEntry');
  const { waitUntil } =
    require('@/test-support/waitUntil') as typeof import('@/test-support/waitUntil');

  const oxyServices = recordingServices('oxyServices');
  const noop = async () => undefined;
  const actions = {
    oxyServices,
    signIn: noop,
    logout: async () => ({ status: 'done' }),
    logoutAll: noop,
    refreshSessions: noop,
    switchToAccount: noop,
    hasIdentity: async () => false,
    getPublicKey: async () => null,
    showBottomSheet: () => undefined,
    openAvatarPicker: () => undefined,
    openAccountDialog: () => undefined,
    ensureDeviceSessionLane: () => null,
    hostRequest: null,
  };
  const wide = {
    ...actions,
    user: null,
    isAuthenticated: false,
    canUsePrivateApi: false,
    isPrivateApiPending: false,
    isAuthResolved: true,
    activeSessionId: null,
    sessions: [],
    isLoading: false,
  };

  const errors: string[] = [];
  const consoleError = jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
  });

  let renderer: import('react-test-renderer').ReactTestRenderer | null = null;
  try {
    await act(async () => {
      renderer = TestRenderer.create(
        <SafeAreaProvider
          initialMetrics={{
            frame: { x: 0, y: 0, width: 400, height: 900 },
            insets: { top: 0, left: 0, right: 0, bottom: 0 },
          }}
        >
          <GestureHandlerRootView>
            <BloomThemeProvider>
              <DataProvider store={new Store()}>
                <OxyRuntimeHandleProvider value={signedOutRuntime()}>
                  <OxyAuthActionsContext.Provider value={actions}>
                    <OxyRuntimeContext.Provider value={wide}>
                      {/* The app's (`BloomProvider`'s), with the adapter it passes. */}
                      <ScrollRestorationProvider adapter={expoRouterScrollAdapter}>
                        <PortalProvider>
                          <Batch4SmokeEntry />
                          <PortalOutlet />
                        </PortalProvider>
                      </ScrollRestorationProvider>
                    </OxyRuntimeContext.Provider>
                  </OxyAuthActionsContext.Provider>
                </OxyRuntimeHandleProvider>
              </DataProvider>
            </BloomThemeProvider>
          </GestureHandlerRootView>
        </SafeAreaProvider>,
      );
    });
    const texts = () =>
      textOf((renderer as import('react-test-renderer').ReactTestRenderer).toJSON());
    await waitUntil(
      () => texts().some((text) => text.startsWith('smoke:done')),
      'the smoke screen draws to its last line',
    );
    // Let effects, seeded queries and any late throw settle.
    for (let tick = 0; tick < 20; tick += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
    return { texts: texts(), errors };
  } finally {
    await act(async () => {
      (renderer as import('react-test-renderer').ReactTestRenderer | null)?.unmount();
    });
    consoleError.mockRestore();
  }
}

const realFetch = global.fetch;
beforeEach(() => {
  network.length = 0;
  global.fetch = ((input: unknown) => {
    network.push(`fetch(${String(input)})`);
    return Promise.reject(new Error('smoke test: no network (fetch)'));
  }) as typeof fetch;
});
afterEach(() => {
  global.fetch = realFetch;
});

const CAPTIONS = [
  'notifications/private-mentions',
  'AccountInfoScreen',
  'ActionMenuGroup',
  'EmptyState',
  'CommunityNotesScreen',
  'NoteSubmittedSheet',
  'NoteTipList',
  'RateNoteSheet',
  'WritingTipsSheet',
  'ArticleEditor',
  'CommunityPickerSheet',
  'LanePickerSheet',
  'LanguagePickerSheet',
  'FeedFooter',
  'JobFormFields',
  'MembershipContentCard',
  'MembershipTierEditor',
  'PodcastSaveButton',
  'EmbedConsentDialog',
  'CollaboratorsList',
  'EngagementList',
  'ProfilePreview',
  'ProfileMoreMenu',
  'ProfileTabBarRow',
  'ReplyPreferencesSheet',
  'SearchBar',
  'AppearanceSettingsScreen',
  'AvailablePrivacySettingsScreen',
];

function expectAllDrawn({ texts, errors }: Drawn) {
  const failures = texts.filter(
    (text) => text.startsWith('smoke:FAIL') || text.startsWith('smoke:WARN'),
  );
  if (failures.length > 0) {
    // What a tester would read on the device, and what logcat would show.
    process.stdout.write(`${failures.join('\n')}\n--- console.error ---\n${errors.join('\n')}\n`);
  }
  expect(failures).toEqual([]);
  const captions = texts.filter(
    (text) => text.startsWith('smoke:') && !/^smoke:(done|FAIL|WARN|open-action-menu)/.test(text),
  );
  expect(captions).toEqual(CAPTIONS.map((name) => `smoke:${name}`));
  expect(texts).toContain('smoke:done 28/28');
  // The menu opens on demand only, from a button that is not one of the views.
  expect(texts).toContain('smoke:open-action-menu');
  // The column's last line (the open dialogs draw after it, in the overlay root).
  const smokeLines = texts.filter((text) => text.startsWith('smoke:'));
  expect(smokeLines[smokeLines.length - 1]).toBe('smoke:done 28/28');
  expect(network).toEqual([]);
}

/** The data each view was fed reached the screen. */
function expectSampleData({ texts }: Drawn) {
  const all = texts.join('\n');
  expect(all).toMatch(/Only the three of us can read this thread/); // private mentions
  expect(all).toMatch(/Lisbon, Portugal/); // the about page
  expect(all).toMatch(/Rents went up 2,000 a year here/); // the notes hub's post
  expect(all).toMatch(/Bloom developers/); // the joined community
  expect(all).toMatch(/Field notes/); // the lane
  expect(all).toMatch(/Which build do we ship first\?/); // the members' post
  expect(all).toMatch(/Readers/); // the tier
  expect(all).toMatch(/Omar Haddad/); // a liker
  expect(all).toMatch(/Inés Okafor/); // the hover card
}

/** The counted strings, as English draws them: both forms reached the screen. */
function expectBothPluralForms({ texts }: Drawn) {
  const all = texts.join('\n');
  expect(all).toMatch(/\b1 post\b/);
  expect(all).toMatch(/\b4 posts\b/);
}

describe('batch 4 smoke screen', () => {
  it('draws all 28 views with their data, both plural forms, with no network', async () => {
    const drawn = await drawSmokeScreen();
    expectAllDrawn(drawn);
    expectSampleData(drawn);
    expectBothPluralForms(drawn);
  }, 180_000);

  it('without Intl.PluralRules, as release Hermes', async () => {
    const intl = Intl as { PluralRules?: typeof Intl.PluralRules };
    const saved = intl.PluralRules;
    delete intl.PluralRules;
    try {
      const drawn = await drawSmokeScreen();
      process.stdout.write(
        `no-Intl run:\n${drawn.texts.filter((text) => text.startsWith('smoke:')).join('\n')}\n`,
      );
      expectAllDrawn(drawn);
      expectSampleData(drawn);
      expectBothPluralForms(drawn);
    } finally {
      intl.PluralRules = saved;
    }
  }, 180_000);
});
