/**
 * The bd11r2477 smoke screen (the reader-state store, #2477) runs its 4 cases to
 * `smoke:ReaderState(<what>) ok`, no `smoke:FAIL`, and `smoke:done 4/4`, without reading the
 * network.
 */
import 'react-native-gesture-handler/jestSetup';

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

it('a revealed warning, an expanded post, a translation and a dismissed card hold after scrolling away and back', async () => {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { Bd11r2477SmokeEntry } =
    require('../Bd11r2477SmokeEntry') as typeof import('../Bd11r2477SmokeEntry');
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
            <Bd11r2477SmokeEntry />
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
    for (const name of ['ContentWarning', 'LongPost', 'Translation', 'Interstitial']) {
      expect(drawn).toContain(`smoke:ReaderState(${name}) ok`);
    }
    expect(drawn).toContain('smoke:done 4/4');
    expect(network).toEqual([]);
    expect(errors.filter((line) => line.includes('smoke:FAIL'))).toEqual([]);
  } finally {
    await act(async () => {
      (renderer as import('react-test-renderer').ReactTestRenderer | null)?.unmount();
    });
    consoleError.mockRestore();
  }
});
