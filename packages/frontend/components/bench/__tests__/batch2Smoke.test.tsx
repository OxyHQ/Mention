/**
 * The batch 2 smoke screen draws all 32 views: 32 `smoke:<Name>` captions in order, no
 * `smoke:FAIL`, and `smoke:done 32/32`, without reading the network.
 *
 * Run twice: as Jest's Node has it, and with `Intl.PluralRules` deleted, as release Hermes has
 * it, which the stdlib (bloom-language 2.9.0 / compiler 1.16.0) draws through its own rules.
 *
 * Under Jest the SDK's client entry is its CommonJS build (`moduleNameMapper`), so the screen's
 * runtime handle and profile source are that build's, and the app's providers above the screen
 * are stood in for: a signed-out Oxy runtime, a services object that records any call, a fetch
 * that refuses, the settings modal's context. The `.bloom` views and their Mention hooks are real;
 * the feed's post row and the SDK's follow buttons and hooks are stand-ins (see the mocks).
 *
 * Two views hold a dialog in their own state: the test also presses them open
 * (JobCurrencyField's row, MerchantInstallmentSettings' button), as a tester would.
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

// The SDK's display-price module reads `@peable.to/sdk/display`, whose Jest condition is ESM.
const PEABLE_SDK = path.join(
  __dirname,
  '../../../../../node_modules/@oxy.so/services/node_modules/@peable.to/sdk/dist',
);
jest.doMock(path.join(PEABLE_SDK, 'esm/display.js'), () =>
  jest.requireActual(path.join(PEABLE_SDK, 'cjs/display.js')),
);

jest.mock('../smokeRuntimeHandle', () => {
  const nodePath = require('node:path');
  const ui = nodePath.join(
    __dirname,
    '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui',
  );
  return {
    OxyRuntimeHandleProvider: require(nodePath.join(ui, 'runtime/runtimeContext.js'))
      .OxyRuntimeHandleProvider,
    userByUsername: require(nodePath.join(ui, 'data/account.js')).userByUsername,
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
jest.mock('expo-audio', () => ({
  createAudioPlayer: () => ({
    play: () => undefined,
    pause: () => undefined,
    remove: () => undefined,
    seekTo: async () => undefined,
    addListener: () => ({ remove: () => undefined }),
  }),
  setAudioModeAsync: async () => undefined,
}));
// Peable's checkout UI ships as ESM only. Nothing here draws it: CheckoutPlayground's fixture
// sheet opens only in a local dev preview.
jest.mock('@peable.to/sdk/checkout/ui', () => ({
  PeableCheckoutSheet: () => null,
  PeableOrderDetailsSheet: () => null,
  PeableSheetCheckout: () => null,
  SheetPreparationError: class SheetPreparationError extends Error {},
  availableOrderReward: () => null,
  matchingRewardOffers: () => [],
  checkoutFeedbackSounds: {},
  intentSource: () => null,
  sheetSourceFromUrl: () => null,
}));
// FlashList ships as ESM. Its stand-in draws every row it is given (VideoReplies' replies).
jest.mock('@shopify/flash-list', () => {
  const react = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  type MockProps = {
    data?: readonly unknown[] | null;
    renderItem?: (info: { item: unknown; index: number }) => unknown;
    keyExtractor?: (item: unknown, index: number) => string;
    ListHeaderComponent?: unknown;
    ListFooterComponent?: unknown;
    ListEmptyComponent?: unknown;
  };
  const node = (component: unknown) =>
    typeof component === 'function' ? react.createElement(component) : (component ?? null);
  const FlashList = react.forwardRef((props: MockProps, ref: unknown) => {
    react.useImperativeHandle(ref, () => ({
      scrollToOffset: () => undefined,
      scrollToIndex: () => undefined,
      scrollToEnd: () => undefined,
      getScrollableNode: () => null,
      recordInteraction: () => undefined,
    }));
    const data = props.data ?? [];
    return react.createElement(
      View,
      null,
      node(props.ListHeaderComponent),
      data.length === 0 ? node(props.ListEmptyComponent) : null,
      ...data.map((item, index) =>
        react.createElement(
          react.Fragment,
          { key: props.keyExtractor?.(item, index) ?? String(index) },
          props.renderItem?.({ item, index }),
        ),
      ),
      node(props.ListFooterComponent),
    );
  });
  return { FlashList, FlashListRef: undefined };
});
// The app's typography stand-in (`test-support/bloomTypography.js`) lacks the two styles the
// language draws `.textStyle(.title)` and `.subtitle` with: WelcomeScreen's step heading.
jest.mock('@oxy.so/bloom/typography', () => {
  const actual = jest.requireActual('@oxy.so/bloom/typography');
  return { ...actual, Title: actual.H2, Subtitle: actual.Lead };
});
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
    useUserByUsername: require(nodePath.join(ui, 'hooks/queries/useAccountQueries.js'))
      .useUserByUsername,
    useDisplayCurrency: require(nodePath.join(ui, 'hooks/useDisplayCurrency.js'))
      .useDisplayCurrency,
    useDisplayPrice: require(nodePath.join(ui, 'hooks/useDisplayPrice.js')).useDisplayPrice,
    useAccountColorSave: require(nodePath.join(ui, 'hooks/useAccountColor.js')).useAccountColorSave,
    useOxy: context.useOxy,
    useOptionalOxy: context.useOptionalOxy,
    resolveFollowPrimaryAction: require(nodePath.join(ui, 'components/followRules.js'))
      .resolveFollowPrimaryAction,
    OxyAuthPrompt: ({ label }: { label: string }) => react.createElement(Text, null, label),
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

jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/',
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  useFocusEffect: () => undefined,
  useIsFocused: () => true,
  Link: () => null,
  Redirect: () => null,
  Slot: () => null,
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
  /** The screen as it first draws. */
  texts: string[];
  /** The screen once the tap-to-open dialogs are open. */
  opened: string[];
  errors: string[];
}

/** The views that hold their dialog in their own state: what their tap target says. */
const TAP_TO_OPEN = ['EUR · Euro', 'Merchant installment settings'];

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
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { GestureHandlerRootView } = require('react-native-gesture-handler');
  const { ScrollRestorationProvider } = require('@oxy.so/bloom/scroll');
  const { OxyRuntimeHandleProvider } = require(path.join(SERVICES_UI, 'runtime/runtimeContext.js'));
  const { OxyRuntimeContext, OxyAuthActionsContext } = require(
    path.join(SERVICES_UI, 'context/oxyRuntimeContext.js'),
  );
  const { MentionSettingsContext } = require('@/context/MentionSettingsContext');
  const { Batch2SmokeEntry } =
    require('../Batch2SmokeEntry') as typeof import('../Batch2SmokeEntry');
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
    currentLanguage: 'en-US',
    currentLanguages: [],
  };
  // The settings modal's context, which the app mounts above the smoke screen.
  const settings = {
    open: () => undefined,
    close: () => undefined,
    page: 'account',
    navigate: () => undefined,
    afterClose: (action: () => void) => action(),
  };

  // BloomProvider's own default, for a scrollable outside any navigator.
  const noRouterAdapter = {
    useScreenContentId: () => null,
    useScreenFocusEffect: () => undefined,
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
              {/* The app's BloomProvider holds it: Feed (VideoReplies) restores its scroll. */}
              <ScrollRestorationProvider adapter={noRouterAdapter}>
                <DataProvider store={new Store()}>
                  <OxyRuntimeHandleProvider value={signedOutRuntime()}>
                    <OxyAuthActionsContext.Provider value={actions}>
                      <OxyRuntimeContext.Provider value={wide}>
                        <MentionSettingsContext.Provider value={settings}>
                          <PortalProvider>
                            <Batch2SmokeEntry />
                            <PortalOutlet />
                          </PortalProvider>
                        </MentionSettingsContext.Provider>
                      </OxyRuntimeContext.Provider>
                    </OxyAuthActionsContext.Provider>
                  </OxyRuntimeHandleProvider>
                </DataProvider>
              </ScrollRestorationProvider>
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
    const settle = async () => {
      for (let tick = 0; tick < 20; tick += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      }
    };
    await settle();
    const drawn = texts();

    // The two dialogs a view holds in its own state open on a tap, as a tester would open them.
    const root = (renderer as unknown as import('react-test-renderer').ReactTestRenderer).root;
    for (const label of TAP_TO_OPEN) {
      const target = root
        .findAll((node) => typeof node.props.onPress === 'function')
        .filter((node) => textOf(node.children).includes(label))
        .at(-1);
      if (!target) throw new Error(`nothing to press for "${label}"`);
      await act(async () => {
        target.props.onPress();
      });
      await settle();
    }
    return { texts: drawn, opened: texts(), errors };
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
  'ChannelInfoDialog',
  'CommunityPanel',
  'CollabAcceptSheet',
  'DraftsList',
  'ScheduledPostPreview',
  'ScheduledPostsList',
  'ServerDraftPreview',
  'JobDiscoveryResultCard',
  'OrganizationJobRow',
  'NotFoundScreen',
  'CommunityModerationSettings',
  'AccountCategoryLine',
  'ConnectionsHeader',
  'PinnedMediaSection',
  'PrivateBadge',
  'ProfileSkeleton',
  'NotificationSkeleton',
  'CheckoutPlaygroundScreen',
  'MerchantInstallmentSettings',
  'WelcomeScreen',
  'QuoteCard',
  'JobCurrencyField',
  'PostLanguageSheet',
  'ProfileMeta',
  'PlusDisplayEstimate',
  'RoomsListSkeleton',
  'account',
  'edit-profile',
  'language',
  'useOxyIdentityRows',
  'VideoReplies',
  'thread-preferences',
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
    (text) => text.startsWith('smoke:') && !/^smoke:(done|FAIL|WARN)/.test(text),
  );
  expect(captions).toEqual(CAPTIONS.map((name) => `smoke:${name}`));
  expect(texts).toContain('smoke:done 32/32');
  // The one read the fixture cannot answer: PlusDisplayEstimate's EUR rates, which the SDK reads
  // from FairCoin itself (`readDisplayRates`, global fetch). It is refused here, as offline, and
  // the estimate draws its "unavailable" form. On an offline device it is never sent.
  expect(network.filter((call) => !EUR_RATES_READ.test(call))).toEqual([]);
}

const EUR_RATES_READ = /^fetch\(https:\/\/explorer\.fairco\.in\/api\/price\)$/;

/**
 * The plural forms, as English draws them: each counted string at 1 and at 3 or more. A thread
 * draft is at least two posts, so `compose.draftWithThread` draws 2 and 3. English has one form
 * for `settings.editProfile.linksCount` ("{{count}} links"), so it reads "1 links".
 */
function expectBothPluralForms({ texts }: Drawn) {
  for (const form of [
    '1 minute ago',
    '3 minutes ago',
    '1 hour ago',
    '3 hours ago',
    '1 day ago',
    '3 days ago',
    'Thread (2 posts)',
    'Thread (3 posts)',
    '1 links',
    '3 links',
  ]) {
    expect(texts).toContain(form);
  }
  // `compose.draftWithMedia`: DraftsList's device and server rows, ScheduledPostsList's rows.
  expect(texts.filter((text) => text === '1 media')).toHaveLength(3);
  expect(texts.filter((text) => text === '3 media')).toHaveLength(3);
}

/** The tap-to-open dialogs drew, and nothing failed in them. */
function expectDialogsOpen({ opened }: Drawn) {
  expect(opened.filter((text) => text.startsWith('smoke:FAIL'))).toEqual([]);
  expect(opened).toContain('Choose a currency');
  expect(opened).toContain('USD');
  expect(opened.some((text) => /^Pay in 4/i.test(text) || text.includes('pay_in_4'))).toBe(true);
}

describe('batch 2 smoke screen', () => {
  it('draws all 32 views, both plural forms, with no network', async () => {
    const drawn = await drawSmokeScreen();
    expectAllDrawn(drawn);
    expectBothPluralForms(drawn);
    expectDialogsOpen(drawn);
  }, 120_000);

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
      expectBothPluralForms(drawn);
      expectDialogsOpen(drawn);
    } finally {
      intl.PluralRules = saved;
    }
  }, 120_000);
});
