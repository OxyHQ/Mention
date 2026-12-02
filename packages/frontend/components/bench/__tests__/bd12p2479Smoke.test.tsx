/**
 * The bd12p2479 smoke screen (the live-presence store, #2479) runs its 3 cases to
 * `smoke:LivePresence(<case>) ok`, no `smoke:FAIL`, and `smoke:done 3/3`, without reading the
 * network.
 *
 * The app's routes are the screen's `children`, as `app/_layout.tsx` passes them; here a stand-in
 * feed with a live avatar (the home feed's post headers are live avatars). On the 8a (12-03) the
 * feed was drawn under the screen and its avatars kept the poll wanted ("demand stayed with no
 * avatar on screen"); the routes now mount only once the screen is dismissed.
 */
import 'react-native-gesture-handler/jestSetup';

// The live avatars hold the router (to join a room when pressed); the screen never presses one.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  router: { push: jest.fn() },
}));

const network: string[] = [];
const realFetch = global.fetch;
beforeEach(() => {
  network.length = 0;
  global.fetch = ((input: unknown) => {
    network.push(`fetch(${String(input)})`);
    return Promise.reject(new Error('smoke test: no network'));
  }) as typeof fetch;
});
afterEach(() => {
  global.fetch = realFetch;
});

function textOf(node: unknown): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  return textOf((node as { children?: unknown[] | null }).children ?? []);
}

it('a live list rings only its hosts, unchanged lists re-render nobody, demand follows the avatars', async () => {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { Bd12p2479SmokeEntry } =
    require('../Bd12p2479SmokeEntry') as typeof import('../Bd12p2479SmokeEntry');
  const { LiveAvatar } = require('@/components/ui/LiveAvatar');
  const { Text } = require('react-native');
  const { useHasLivePresenceDemand } = require('@/stores/livePresenceStore');
  let feedDemand: boolean | null = null;
  function Feed() {
    feedDemand = useHasLivePresenceDemand();
    return (
      <>
        <Text>app: home feed</Text>
        <LiveAvatar userId="bd12-smoke-feed-author" size={40} />
      </>
    );
  }
  // The screen's script waits on real timers.
  const waitUntil = async (predicate: () => boolean, description: string) => {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      if (predicate()) return;
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }
    throw new Error(`never saw: ${description}`);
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
          <BloomThemeProvider>
            <Bd12p2479SmokeEntry>
              <Feed />
            </Bd12p2479SmokeEntry>
          </BloomThemeProvider>
        </SafeAreaProvider>,
      );
    });
    const texts = () =>
      textOf((renderer as import('react-test-renderer').ReactTestRenderer).toJSON());
    await waitUntil(
      () => texts().some((text) => text.startsWith('smoke:done')),
      'the smoke screen runs to its last line',
    );
    const drawn = texts();
    process.stdout.write(`${drawn.filter((text) => text.startsWith('smoke:')).join('\n')}\n`);
    expect(drawn.filter((text) => text.startsWith('smoke:FAIL'))).toEqual([]);
    expect(drawn).toContain('smoke:LivePresence(GoLive) ok');
    expect(drawn).toContain('smoke:LivePresence(Changes) ok');
    expect(drawn).toContain('smoke:LivePresence(Demand) ok');
    expect(drawn).toContain('smoke:done 3/3');
    expect(network).toEqual([]);
    expect(errors.filter((line) => line.includes('smoke:FAIL'))).toEqual([]);
    expect(drawn).not.toContain('app: home feed');

    // "show app": the routes mount, and their avatar is a presence reader again.
    const showApp = (
      renderer as unknown as import('react-test-renderer').ReactTestRenderer
    ).root.findAll(
      (node) =>
        node.props.testID === 'bd12p2479-show-app' && typeof node.props.onPress === 'function',
    )[0];
    await act(async () => {
      showApp.props.onPress();
    });
    await waitUntil(() => texts().includes('app: home feed'), 'the app shows after the screen');
    await waitUntil(() => feedDemand === true, "the feed's avatar wants the poll");
  } finally {
    await act(async () => {
      (renderer as import('react-test-renderer').ReactTestRenderer | null)?.unmount();
    });
    consoleError.mockRestore();
  }
}, 30_000);
