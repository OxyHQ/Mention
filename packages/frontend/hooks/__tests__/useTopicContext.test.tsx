import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { exampleNotice } from '@/test-support/topicContext';
import { waitUntil } from '@/test-support/waitUntil';
import { useTopicContext } from '../useTopicContext';

const mockMatch = jest.fn();

jest.mock('@/services/topicContextService', () => ({
  topicContextService: { match: (...args: unknown[]) => mockMatch(...args) },
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'es' } }),
}));

function Probe(props: Parameters<typeof useTopicContext>[0]) {
  const notices = useTopicContext(props);
  return <Text>{notices.map((notice) => notice.id).join(',')}</Text>;
}

let mounted: TestRenderer.ReactTestRenderer | undefined;
let client: QueryClient;
const shown = () => mounted?.root.findByType(Text).props.children;
async function render(props: Parameters<typeof useTopicContext>[0]) {
  await act(async () => {
    const content = (
      <QueryClientProvider client={client}>
        <Probe {...props} />
      </QueryClientProvider>
    );
    if (mounted) mounted.update(content);
    else mounted = TestRenderer.create(content);
  });
}

beforeEach(() => {
  mockMatch.mockReset();
  client = new QueryClient();
});
afterEach(() => {
  act(() => mounted?.unmount());
  mounted = undefined;
  client.clear();
});

describe('useTopicContext', () => {
  it('asks for the notices of what is being looked at, in the reader’s language', async () => {
    mockMatch.mockResolvedValue([exampleNotice]);
    await render({ surface: 'search', query: '  example-term ' });

    await waitUntil(() => shown() === exampleNotice.id, 'the notice');
    expect(mockMatch).toHaveBeenCalledWith(
      {
        surface: 'search',
        query: 'example-term',
        hashtag: undefined,
        locale: 'es',
      },
      expect.objectContaining({ aborted: false }),
    );
  });

  it('asks nothing when there is nothing to match', async () => {
    await render({ surface: 'search', query: '   ' });
    expect(mockMatch).not.toHaveBeenCalled();
    expect(shown()).toBe('');
  });

  it('cancels the old query and never lets a late response replace the next notice', async () => {
    let resolveFirst!: (items: unknown[]) => void;
    mockMatch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    mockMatch.mockResolvedValueOnce([exampleNotice]);
    await render({ surface: 'search', query: 'first' });
    const signal = mockMatch.mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await render({ surface: 'search', query: 'second' });
    expect(signal.aborted).toBe(true);
    await waitUntil(() => shown() === exampleNotice.id, 'second notice');
    await act(async () => resolveFirst([{ ...exampleNotice, id: 'first-notice' }]));
    expect(shown()).toBe(exampleNotice.id);
  });

  it('omits inputs beyond the public API limits instead of matching a prefix', async () => {
    await render({ surface: 'search', query: 's'.repeat(201) });
    await render({ surface: 'hashtag', hashtag: 'a'.repeat(81) });
    expect(mockMatch).not.toHaveBeenCalled();
  });

  it('shows nothing, and does not retry, when the request fails', async () => {
    mockMatch.mockRejectedValue(new Error('down'));
    await render({ surface: 'hashtag', hashtag: 'ExampleTag' });

    await waitUntil(() => mockMatch.mock.calls.length > 0, 'the request');
    expect(shown()).toBe('');
    expect(mockMatch).toHaveBeenCalledTimes(1);
  });
});
