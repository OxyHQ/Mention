import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toElement } from '@oxy.so/bloom-language/core';
import { SuggestedUsers } from '../SuggestedUsers.bloom';

/**
 * Who the suggestion row offers: the shared recommendations by default, the
 * accounts similar to a profile when it names one (falling back to the
 * recommendations when that lookup fails), never the profile itself, never one
 * the reader dismissed, and at most `maxCards`.
 */

const mockSimilar = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'viewer' },
    oxyServices: { users: { similar: mockSimilar, getMany: jest.fn(async () => []) } },
  }),
}));

let mockRecommendations: { id: string; name: { displayName: string } }[] = [];
const mockUseRecommendations = jest.fn();
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: (options: { enabled?: boolean }) => {
    mockUseRecommendations(options);
    return { recommendations: options.enabled === false ? [] : mockRecommendations };
  },
}));
// The shared profile card (its follow button, gestures and queries) is the
// cards' concern: here it shows the name and the dismiss control it is handed.
jest.mock('@/components/ProfileCard', () => {
  const { Text, View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ProfileCard: ({
      profile,
      accessory,
    }: {
      profile: { name: { displayName: string } };
      accessory?: React.ReactNode;
    }) => (
      <View>
        <Text>{profile.name.displayName}</Text>
        {accessory}
      </View>
    ),
  };
});
// The card reads the actor cache for a fresher name and avatar; here it has none.
jest.mock('@/hooks/useCachedUser', () => ({ useCachedUserSnapshot: () => undefined }));
jest.mock('@/utils/userEnrichment', () => ({
  enrichMissingAvatars: jest.fn(async () => undefined),
}));
jest.mock('@/lib/actorCache', () => ({
  ...jest.requireActual('@/lib/actorCache'),
  actorWriter: () => ({ cacheActors: jest.fn() }),
}));
jest.mock('react-i18next', () => ({
  ...jest.requireActual('react-i18next'),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const person = (id: string) => ({ id, username: id, name: { displayName: `Person ${id}` } });

async function render(props: Parameters<typeof SuggestedUsers>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>{toElement(SuggestedUsers(props))}</QueryClientProvider>,
    );
  });
  // Let the similarity query settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return renderer;
}

function texts(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => typeof node.props.children === 'string')
    .map((node) => node.props.children as string);
}

beforeEach(() => {
  mockSimilar.mockReset();
  mockUseRecommendations.mockClear();
  mockRecommendations = [person('a'), person('b'), person('c')];
});

describe('SuggestedUsers', () => {
  it('offers the shared recommendations under its title, at most maxCards of them', async () => {
    const renderer = await render({ title: 'People to follow', maxCards: 2 });
    const drawn = texts(renderer);
    expect(drawn).toContain('People to follow');
    expect(drawn).toContain('Person a');
    expect(drawn).toContain('Person b');
    expect(drawn).not.toContain('Person c');
    expect(mockSimilar).not.toHaveBeenCalled();
  });

  it('offers the accounts similar to a profile, never the profile itself', async () => {
    mockSimilar.mockResolvedValue([person('source'), person('x'), person('y')]);
    const renderer = await render({ sourceUserId: 'source' });
    const drawn = texts(renderer);
    expect(mockSimilar).toHaveBeenCalledWith('source');
    expect(drawn).toContain('Person x');
    expect(drawn).toContain('Person y');
    expect(drawn).not.toContain('Person source');
    expect(drawn).not.toContain('Person a');
    // The recommendations are not fetched while the similarity answer stands.
    expect(mockUseRecommendations).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('falls back to the recommendations when the similarity lookup fails', async () => {
    mockSimilar.mockRejectedValue(new Error('down'));
    const renderer = await render({ sourceUserId: 'source' });
    expect(mockUseRecommendations).toHaveBeenLastCalledWith({ enabled: true });
    expect(texts(renderer)).toContain('Person a');
  });

  it('drops a dismissed account', async () => {
    const renderer = await render();
    const dismiss = renderer.root.findAll(
      (node) =>
        typeof node.props.onPress === 'function' &&
        /dismiss/i.test(String(node.props.accessibilityLabel ?? '')),
    );
    expect(dismiss.length).toBeGreaterThan(0);
    await act(async () => dismiss[0].props.onPress());
    expect(texts(renderer)).not.toContain('Person a');
    expect(texts(renderer)).toContain('Person b');
  });

  it('draws nothing while hidden', async () => {
    const renderer = await render({ visible: false });
    expect(renderer.toJSON()).toBeNull();
    expect(mockUseRecommendations).toHaveBeenLastCalledWith({ enabled: false });
  });
});
