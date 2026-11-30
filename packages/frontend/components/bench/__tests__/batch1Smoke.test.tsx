/**
 * The batch 1 smoke screen draws all 16 views: 16 `smoke:<Name>` captions, no `smoke:FAIL`, and
 * `smoke:done 16/16`, without reading the network.
 *
 * Run twice: as Jest's Node has it, and with `Intl.PluralRules` deleted, as release Hermes has
 * it. The second needs the stdlib's own plural rules (bloom-language 2.8.1 / compiler 1.16.0); on
 * an older compiler it pins the crash instead (`OLD_STDLIB_FAILURES`), drawn in place of the view.
 *
 * Under Jest the SDK's client entry is its CommonJS build (`moduleNameMapper`), so the screen's
 * runtime handle is that build's, and the app's providers above the screen are stood in for:
 * a signed-out Oxy runtime, a services object that records any call, a fetch that refuses. The
 * `.bloom` views and their Mention hooks are real; the feed's post row (inside DraftPreview) and
 * the SDK's follow buttons and hooks are stand-ins (see the mocks).
 */
import 'react-native-gesture-handler/jestSetup';
import path from 'node:path';

const SERVICES_UI = path.join(
  __dirname,
  '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui',
);
const COMPILER_VERSION: string = require(
  path.join(__dirname, '../../../../../node_modules/@oxy.so/bloom-language-compiler/package.json'),
).version;

// The SDK's CommonJS build requires these subpaths of `@oxy.so/core`, whose `react-native`
// condition (Jest's under jest-expo) is ESM; the app's config maps only the root and `/logger`.
for (const subpath of ['session', 'host', 'crypto', 'civic', 'inference']) {
  jest.doMock(`@oxy.so/core/${subpath}`, () =>
    jest.requireActual(
      path.join(__dirname, `../../../../../node_modules/@oxy.so/core/dist/cjs/${subpath}/index.js`),
    ),
  );
}

jest.mock('../smokeRuntimeHandle', () =>
  require(
    require('node:path').join(
      __dirname,
      '../../../../../node_modules/@oxy.so/services/lib/commonjs/ui/runtime/runtimeContext.js',
    ),
  ),
);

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

jest.mock('@/context/MentionSettingsContext', () => ({
  ...jest.requireActual('@/context/MentionSettingsContext'),
  useSettingsBack: () => () => undefined,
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
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { GestureHandlerRootView } = require('react-native-gesture-handler');
  const { OxyRuntimeHandleProvider } = require(path.join(SERVICES_UI, 'runtime/runtimeContext.js'));
  const { OxyRuntimeContext, OxyAuthActionsContext } = require(
    path.join(SERVICES_UI, 'context/oxyRuntimeContext.js'),
  );
  const { Batch1SmokeEntry } =
    require('../Batch1SmokeEntry') as typeof import('../Batch1SmokeEntry');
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
                      <PortalProvider>
                        <Batch1SmokeEntry />
                        <PortalOutlet />
                      </PortalProvider>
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
  'DraftPreview',
  'FollowedByRow',
  'ProfileMovedNotice',
  'ProfileWriters',
  'DeckAddPanel',
  'LocalCheckoutCardEntry',
  'VideoFeedTabs',
  'WhoToFollowWidget',
  'interests',
  'online-status',
  'profile-visibility',
  'hide-counts',
  'tags-mentions',
  'deck',
  'external-media',
  'ThreadSortGroup',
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
  expect(texts).toContain('smoke:done 16/16');
  expect(network).toEqual([]);
}

/** The plural forms, as English draws them: both forms of both strings reached a screen. */
function expectBothPluralForms({ texts }: Drawn) {
  const all = texts.join('\n');
  expect(all).toMatch(/First post of 1 more/);
  expect(all).toMatch(/First post of 3 more/);
  expect(all).toMatch(/and 1 other\b/);
  expect(all).toMatch(/and 3 others/);
}

const [major, minor] = COMPILER_VERSION.split('.').map(Number);
const stdlibHasOwnPluralRules = major > 1 || (major === 1 && minor >= 16);

/**
 * What an older stdlib draws without `Intl.PluralRules`: it asks `Intl.PluralRules` only for a key
 * whose catalog entry has plural forms. Of batch 1's two counted strings only
 * `profile.followedBy.many` has them (`_one`/`_other`); `compose.draftPreviewThread` is one string
 * in every locale, so DraftPreview never reaches it.
 */
const OLD_STDLIB_FAILURES = [
  'smoke:FAIL FollowedByRow(count 1) Intl.PluralRules is not a constructor',
  'smoke:FAIL FollowedByRow(count 3) Intl.PluralRules is not a constructor',
];

describe('batch 1 smoke screen', () => {
  it('draws all 16 views, both plural forms, with no network', async () => {
    const drawn = await drawSmokeScreen();
    expectAllDrawn(drawn);
    expectBothPluralForms(drawn);
  }, 60_000);

  it(`without Intl.PluralRules, as release Hermes (compiler ${COMPILER_VERSION})`, async () => {
    const intl = Intl as { PluralRules?: typeof Intl.PluralRules };
    const saved = intl.PluralRules;
    delete intl.PluralRules;
    try {
      const drawn = await drawSmokeScreen();
      process.stdout.write(
        `no-Intl run (compiler ${COMPILER_VERSION}):\n${drawn.texts
          .filter((text) => text.startsWith('smoke:'))
          .join('\n')}\n`,
      );
      if (stdlibHasOwnPluralRules) {
        expectAllDrawn(drawn);
        expectBothPluralForms(drawn);
      } else {
        // The screen reaches the crash, shows it in place of the view, and draws the rest.
        expect(drawn.texts.filter((text) => text.startsWith('smoke:FAIL'))).toEqual(
          OLD_STDLIB_FAILURES,
        );
        expect(drawn.texts).toContain('smoke:done 15/16');
        expect(network).toEqual([]);
      }
    } finally {
      intl.PluralRules = saved;
    }
  }, 60_000);
});
