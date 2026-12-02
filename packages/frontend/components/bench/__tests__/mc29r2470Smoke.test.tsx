/**
 * The mc29r2470 smoke screen (the live feature runtime, #2470) runs its 3 cases to
 * `smoke:LiveRuntime(<case>) ok`, no `smoke:FAIL`, and `smoke:done 3/3`, beside the app's own
 * `LiveFeatureHost`. The Syra SDK and LiveKit are stand-ins here; the release build uses the real ones.
 */
import 'react-native-gesture-handler/jestSetup';
import type { ReactNode } from 'react';

const mockSyraController = {
  activeRoomId: null,
  joinLiveRoom: jest.fn(),
  leaveLiveRoom: jest.fn(),
};
jest.mock('@/lib/livekit', () => ({ initLiveKit: jest.fn() }));
jest.mock('@/lib/liveConfig', () => ({ liveConfig: { apiUrl: 'https://live.example' } }));
jest.mock('@syra.fm/sdk/live', () => ({
  LiveConfigProvider: ({ children }: { children: ReactNode }) => children,
  LiveRoomProvider: ({ children }: { children: ReactNode }) => children,
  useLiveRoom: () => mockSyraController,
  CreateRoomSheet: () => null,
}));

function textOf(node: unknown): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  return textOf((node as { children?: unknown[] | null }).children ?? []);
}

it('the runtime chunk loads, binds one room controller and stays mounted', async () => {
  const TestRenderer = require('react-test-renderer') as typeof import('react-test-renderer');
  const { act } = TestRenderer;
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { LiveFeatureHost } =
    require('@/components/providers/LiveFeatureProviders') as typeof import('@/components/providers/LiveFeatureProviders');
  const { Mc29r2470SmokeEntry } =
    require('../Mc29r2470SmokeEntry') as typeof import('../Mc29r2470SmokeEntry');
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
            <LiveFeatureHost />
            <Mc29r2470SmokeEntry />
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
    for (const name of ['Chunk', 'Bind', 'Stable']) {
      expect(drawn).toContain(`smoke:LiveRuntime(${name}) ok`);
    }
    expect(drawn).toContain('smoke:done 3/3');
    expect(mockSyraController.joinLiveRoom).not.toHaveBeenCalled();
    expect(errors.filter((line) => line.includes('smoke:FAIL'))).toEqual([]);
  } finally {
    await act(async () => {
      (renderer as import('react-test-renderer').ReactTestRenderer | null)?.unmount();
    });
    consoleError.mockRestore();
  }
}, 30_000);
