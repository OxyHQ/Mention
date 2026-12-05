jest.mock('@oxy.so/bloom/skeleton', () => require('@/test-support/bloomSkeleton'));
import { toElement } from '@oxy.so/bloom-language/core';
import { toast } from '@oxy.so/bloom/toast';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { waitUntil } from '@/test-support/waitUntil';

import { MutedLanesScreen } from '../privacy/muted-lanes.bloom';

/**
 * Settings → Privacy → Muted lanes lists the lanes this reader silenced, each with its publisher,
 * and puts one back with Unmute. A muted lane is a timeline preference, so unmuting tells every
 * open feed to reload its lanes.
 */

const mockAuth = { isAuthenticated: true, user: { id: 'viewer-1' }, canUsePrivateApi: true };
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  OxySignInButton: () => null,
}));
const mockListMuted = jest.fn();
const mockUnmute = jest.fn();
jest.mock('@/services/lanesService', () => ({
  lanesService: {
    listMuted: (...args: unknown[]) => mockListMuted(...args),
    unmute: (...args: unknown[]) => mockUnmute(...args),
  },
}));
const mockNoteLaneListsChanged = jest.fn();
jest.mock('@/stores/laneInvalidation', () => ({
  noteLaneListsChanged: (...args: unknown[]) => mockNoteLaneListsChanged(...args),
}));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/button', () => {
  const { Text, TouchableOpacity } =
    jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Button: ({ children, onPress }: { children: React.ReactNode; onPress?: () => void }) => (
      <TouchableOpacity accessibilityRole="button" onPress={onPress}>
        <Text>{children}</Text>
      </TouchableOpacity>
    ),
  };
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ ListSkeleton: () => 'list-skeleton' }));
// The states the screen hands the shared empty states, drawn as a host element that keeps them.
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: (props: {
    title: string;
    error?: { title: string; onRetry?: () => Promise<void> };
  }) =>
    jest
      .requireActual<typeof import('@oxy.so/bloom-language/core')>('@oxy.so/bloom-language/core')
      .Embed(
        jest.requireActual<typeof import('react')>('react').createElement('EmptyState', props),
      ),
}));
jest.mock('@/components/common/SignInEmptyState.bloom', () => ({
  SignInEmptyState: (props: { label: string }) =>
    jest
      .requireActual<typeof import('@oxy.so/bloom-language/core')>('@oxy.so/bloom-language/core')
      .Embed(jest.requireActual<typeof import('react')>('react').createElement('SignIn', props)),
}));

const lanes = [
  { lane: { id: 'lane-1', name: 'Lane one' }, owner: { id: 'o1', username: 'ana' } },
  { lane: { id: 'lane-2', name: 'Lane two' }, owner: { id: 'o2', username: 'bo' } },
];

const mounted: { renderer: TestRenderer.ReactTestRenderer; client: QueryClient }[] = [];

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>{toElement(MutedLanesScreen())}</QueryClientProvider>,
    );
  });
  mounted.push({ renderer, client });
  await waitUntil(
    () => !JSON.stringify(renderer.toJSON()).includes('list-skeleton'),
    'the muted lanes drawn in place of their skeleton',
  );
  return renderer;
}

// Leave nothing mounted: a tree and its query client outliving the suite fire into the next one.
afterEach(() => {
  for (const { renderer, client } of mounted.splice(0)) {
    act(() => renderer.unmount());
    client.clear();
  }
});

beforeEach(() => {
  mockAuth.isAuthenticated = true;
  mockListMuted.mockReset();
  mockUnmute.mockReset();
  mockNoteLaneListsChanged.mockReset();
  jest.mocked(toast).mockReset();
});

describe('MutedLanesScreen', () => {
  it('lists each muted lane under its publisher’s handle', async () => {
    mockListMuted.mockResolvedValue(lanes);
    const text = JSON.stringify((await render()).toJSON());
    expect(text).toContain(catalogText('lanes.muted.description'));
    expect(text).toContain('Lane one');
    expect(text).toContain('@ana');
    expect(text).toContain('Lane two');
    expect(text).toContain('@bo');
  });

  it('unmutes a lane, tells the feeds, and says so', async () => {
    mockListMuted.mockResolvedValue(lanes);
    mockUnmute.mockResolvedValue(undefined);
    const renderer = await render();
    const [first] = renderer.root.findAllByProps({ accessibilityRole: 'button' });
    await act(async () => {
      first?.props.onPress();
    });
    await waitUntil(() => mockNoteLaneListsChanged.mock.calls.length > 0, 'the feeds told');
    expect(mockUnmute).toHaveBeenCalledWith('lane-1');
    expect(mockNoteLaneListsChanged).toHaveBeenCalledWith('mute');
    expect(toast).toHaveBeenCalledWith(catalogText('lanes.muted.unmuted'), { type: 'success' });
  });

  it('says so when a lane cannot be unmuted', async () => {
    mockListMuted.mockResolvedValue(lanes);
    mockUnmute.mockRejectedValue(new Error('offline'));
    const renderer = await render();
    const [first] = renderer.root.findAllByProps({ accessibilityRole: 'button' });
    await act(async () => {
      first?.props.onPress();
    });
    await waitUntil(() => jest.mocked(toast).mock.calls.length > 0, 'the failure shown');
    expect(mockNoteLaneListsChanged).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.any(String), { type: 'error' });
  });

  it('shows the empty state when nothing is muted', async () => {
    mockListMuted.mockResolvedValue([]);
    const renderer = await render();
    expect(renderer.root.findByType('EmptyState' as never).props.title).toBe(
      catalogText('lanes.muted.empty'),
    );
  });

  it('offers a retry when the lanes cannot be read', async () => {
    mockListMuted.mockRejectedValue(new Error('offline'));
    const renderer = await render();
    const state = renderer.root.findByType('EmptyState' as never).props;
    expect(state.error.title).toBe(catalogText('lanes.muted.loadFailed'));
    mockListMuted.mockClear();
    await act(async () => {
      await state.error.onRetry();
    });
    expect(mockListMuted).toHaveBeenCalledTimes(1);
  });

  it('asks a signed-out reader to sign in', async () => {
    mockAuth.isAuthenticated = false;
    const renderer = await render();
    expect(renderer.root.findByType('SignIn' as never).props.label).toBe(
      catalogText('lanes.muted.signInRequired'),
    );
  });
});
