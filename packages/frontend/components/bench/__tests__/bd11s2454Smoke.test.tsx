/**
 * The bd11s2454 smoke screen (the safety-filters signal, #2454) runs its 2 cases to
 * `smoke:SafetyFilters(<case>) ok`, no `smoke:FAIL`, and `smoke:done 2/2`, without reading the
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

it('a sensitive-content flip reaches the gated caches and the mounted feed; a reset clears it', async () => {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { Bd11s2454SmokeEntry } =
    require('../Bd11s2454SmokeEntry') as typeof import('../Bd11s2454SmokeEntry');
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
            <Bd11s2454SmokeEntry />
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
    expect(drawn).toContain('smoke:SafetyFilters(Toggle) ok');
    expect(drawn).toContain('smoke:SafetyFilters(Reset) ok');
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
