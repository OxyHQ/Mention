import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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

let seen: unknown[] = [];
function Probe(props: Parameters<typeof useTopicContext>[0]) {
  seen = useTopicContext(props);
  return null;
}

let mounted: TestRenderer.ReactTestRenderer | undefined;
async function render(props: Parameters<typeof useTopicContext>[0]) {
  const client = new QueryClient();
  await act(async () => {
    mounted = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Probe {...props} />
      </QueryClientProvider>,
    );
  });
}

beforeEach(() => {
  mockMatch.mockReset();
  seen = [];
});
afterEach(() => {
  act(() => mounted?.unmount());
  mounted = undefined;
});

describe('useTopicContext', () => {
  it('asks for the notices of what is being looked at, in the reader’s language', async () => {
    mockMatch.mockResolvedValue([exampleNotice]);
    await render({ surface: 'search', query: '  example-term ' });

    await waitUntil(() => seen.length === 1, 'the notice');
    expect(mockMatch).toHaveBeenCalledWith({
      surface: 'search',
      query: 'example-term',
      hashtag: undefined,
      locale: 'es',
    });
  });

  it('asks nothing when there is nothing to match', async () => {
    await render({ surface: 'search', query: '   ' });
    expect(mockMatch).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('shows nothing, and does not retry, when the request fails', async () => {
    mockMatch.mockRejectedValue(new Error('down'));
    await render({ surface: 'hashtag', hashtag: 'ExampleTag' });

    await waitUntil(() => mockMatch.mock.calls.length > 0, 'the request');
    expect(seen).toEqual([]);
    expect(mockMatch).toHaveBeenCalledTimes(1);
  });
});
