/**
 * The bd12v2459 smoke screen (the video-sound store, #2459) runs its 2 cases to
 * `smoke:VideoMute(<case>) ok`, no `smoke:FAIL`, and `smoke:done 2/2`, without reading the
 * network.
 */
import 'react-native-gesture-handler/jestSetup';

// The screen saves the choice in device storage (the in-memory mock here).
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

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

it('the mute button flips the drawn player and saves; the next video keeps the choice', async () => {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { Bd12v2459SmokeEntry } =
    require('../Bd12v2459SmokeEntry') as typeof import('../Bd12v2459SmokeEntry');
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
            <Bd12v2459SmokeEntry />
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
    expect(drawn).toContain('smoke:VideoMute(Toggle) ok');
    expect(drawn).toContain('smoke:VideoMute(NextVideo) ok');
    expect(drawn).toContain('smoke:done 2/2');
    expect(network).toEqual([]);
    expect(errors.filter((line) => line.includes('smoke:FAIL'))).toEqual([]);
  } finally {
    await act(async () => {
      (renderer as import('react-test-renderer').ReactTestRenderer | null)?.unmount();
    });
    consoleError.mockRestore();
  }
}, 30_000);

// 8a, 12-03: in the release build a newly shown player drew after the screen's fixed 30 ms
// read, so the smoke reported "shows undefined" while the player drew "muted". The screen now
// waits for the draw; a draw that lands late is still read.
it('reads a player that draws later than 30 ms, and waits for the state it expects', async () => {
  const { waitForDrawn } =
    require('../Bd12v2459SmokeEntry') as typeof import('../Bd12v2459SmokeEntry');
  const drawn = new Map<string, string>();
  const read = (name: string) => drawn.get(name);

  setTimeout(() => drawn.set('third video', 'muted'), 120);
  await expect(waitForDrawn(read, 'third video')).resolves.toBe('muted');

  drawn.set('first video', 'sound');
  setTimeout(() => drawn.set('first video', 'muted'), 120);
  await expect(waitForDrawn(read, 'first video', 'muted')).resolves.toBe('muted');

  await expect(waitForDrawn(read, 'never shown', undefined, 50)).resolves.toBeUndefined();
});
