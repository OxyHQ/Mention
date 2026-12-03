import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toElement } from '@oxy.so/bloom-language';

import { TopicInlineWidgets } from '../TopicWidgets.bloom';

/**
 * The topic page's widgets: who is posting, how the topic moves, and related trends. Nothing is
 * drawn for a term without a live topic, and each widget is drawn only when it has something.
 */

const mockGetTrendTopic = jest.fn();
const mockPush = jest.fn();

jest.mock('@/services/trendingService', () => ({
  trendingService: { getTrendTopic: (...args: unknown[]) => mockGetTrendTopic(...args) },
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: ({ profile }: { profile: { username: string } }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Text>{`profile:${profile.username}`}</Text>;
  },
}));
jest.mock('@oxy.so/bloom/chart-cards/sparkline', () => ({
  Sparkline: ({ data }: { data: number[] }) => {
    const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
    return <Text>{`sparkline:${data.length}`}</Text>;
  },
}));

const liveTopic = {
  term: 'bloom',
  updatedAt: '2026-12-02T10:00:00.000Z',
  volume: 1200,
  authorCount: 45,
  momentum: 0.25,
  series: [1, 3, 2],
  topAuthors: [{ id: 'u1', username: 'ana', name: { full: 'Ana' } }],
  related: [{ term: 'rust lang', displayName: 'Rust', volume: 7 }],
};

async function render(term: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        {toElement(TopicInlineWidgets({ term }))}
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return renderer;
}

const text = (renderer: TestRenderer.ReactTestRenderer) => JSON.stringify(renderer.toJSON());

beforeEach(() => {
  mockGetTrendTopic.mockReset();
  mockPush.mockReset();
});

describe('TopicInlineWidgets', () => {
  it('draws people, movement and related trends for a live topic', async () => {
    mockGetTrendTopic.mockResolvedValue(liveTopic);
    const renderer = await render('bloom');

    expect(mockGetTrendTopic).toHaveBeenCalledWith('bloom');
    const json = text(renderer);
    expect(json).toContain('profile:ana');
    expect(json).toContain('sparkline:3');
    expect(json).toContain('25%');
    expect(json).toContain('Rust');

    const link = renderer.root.findAll(
      (n) => n.props.accessibilityRole === 'link' && typeof n.props.onPress === 'function',
    )[0];
    act(() => link.props.onPress());
    expect(mockPush).toHaveBeenCalledWith('/t/rust%20lang');
  });

  it('draws only the movement when there are no authors or related trends', async () => {
    mockGetTrendTopic.mockResolvedValue({ ...liveTopic, topAuthors: [], related: [] });
    const json = text(await render('bloom'));
    expect(json).toContain('sparkline:3');
    expect(json).not.toContain('profile:');
    expect(json).not.toContain('Rust');
  });

  it('draws nothing for a topic that is not live', async () => {
    mockGetTrendTopic.mockResolvedValue({ ...liveTopic, updatedAt: undefined });
    const json = text(await render('bloom'));
    expect(json).not.toContain('sparkline');
    expect(json).not.toContain('profile:');
  });

  it('does not fetch for an empty term', async () => {
    await render('');
    expect(mockGetTrendTopic).not.toHaveBeenCalled();
  });
});
