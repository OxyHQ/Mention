import '@/test-support/nativeBloomMotion';
import { Button } from '@oxy.so/bloom/button';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { exampleDetail } from '@/test-support/topicContext';
import { waitUntil } from '@/test-support/waitUntil';
import { TopicStatScreen } from '../TopicStatScreen';

const mockStatDetail = jest.fn();
const mockReports = jest.fn();
const mockFeed = jest.fn();

jest.mock('@/services/topicContextService', () => ({
  topicContextService: {
    statDetail: (...args: unknown[]) => mockStatDetail(...args),
    reports: (...args: unknown[]) => mockReports(...args),
  },
}));
jest.mock('@/components/Feed/Feed', () => ({
  __esModule: true,
  default: (props: { listHeaderComponent?: ReactNode }) => {
    mockFeed(props);
    return props.listHeaderComponent ?? null;
  },
}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);
jest.mock('@/lib/navigation/router', () => ({
  // As the real `asChild` link does, hand the destination to what it wraps.
  Link: ({ children, href }: { children: ReactElement; href: string }) =>
    jest.requireActual('react').cloneElement(children, { href }),
}));
jest.mock('@/components/ProfileHoverCard', () => ({
  ProfileHoverCard: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children }: { children: ReactNode }) => children,
  ScreenScrollView: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));

let mounted: TestRenderer.ReactTestRenderer | undefined;

afterEach(() => {
  act(() => mounted?.unmount());
  mounted = undefined;
});

async function render(topicId = 'example-topic', statId = 'example-stat') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <BloomThemeProvider fonts={false}>
          <TopicStatScreen topicId={topicId} statId={statId} />
        </BloomThemeProvider>
      </QueryClientProvider>,
    );
  });
  mounted = renderer;
  return renderer;
}

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');

beforeEach(() => {
  mockStatDetail.mockReset();
  mockReports.mockReset();
  mockFeed.mockReset();
});

describe('TopicStatScreen', () => {
  it('shows the header, then the source accounts feed when an account can be read', async () => {
    mockStatDetail.mockResolvedValue({
      ...exampleDetail,
      feedDescriptor: 'topicstat|example-topic|example-stat',
    });
    const renderer = await render();

    await shows(renderer, 'Example stat header line');
    expect(mockFeed).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'topicstat|example-topic|example-stat',
      }),
    );
  });

  it('says no posts are available, and links the accounts, when none can be read', async () => {
    mockStatDetail.mockResolvedValue(exampleDetail);
    const renderer = await render();

    await shows(renderer, catalogText('topicContext.stat.noPosts'));
    expect(mockFeed).not.toHaveBeenCalled();
    // The account's Mention profile: not an email address, not its page on x.com.
    const hrefs = renderer.root
      .findAll((node) => typeof node.props.href === 'string')
      .map((node) => node.props.href as string);
    expect(hrefs).toContain('/@example-source@x.com');
    expect(hrefs.filter((href) => /^mailto:|\/\/x\.com/.test(href))).toEqual([]);
    expect(texts(renderer)).toContain('@example-source@x.com');
  });

  it('lists reports as title, source and date linking out, and nothing of their text', async () => {
    mockStatDetail.mockResolvedValue({ ...exampleDetail, hasReports: true });
    mockReports.mockResolvedValue([
      {
        title: 'Example report',
        url: 'https://example.org/report',
        publishedAt: '2026-01-05T00:00:00.000Z',
        sourceName: 'Example Reports',
      },
    ]);
    const renderer = await render();

    await shows(renderer, 'Example Reports · January 5, 2026');
    const link = renderer.root.findAllByProps({ href: 'https://example.org/report' })[0];
    expect(link?.props.target).toBe('_blank');
    expect(link?.props.children).toBe('Example report');
  });

  it('keeps the screen when the reports cannot be loaded', async () => {
    mockStatDetail.mockResolvedValue({ ...exampleDetail, hasReports: true });
    mockReports.mockRejectedValue(new Error('down'));
    const renderer = await render();

    await shows(renderer, catalogText('topicContext.stat.reportsError'));
    expect(texts(renderer)).toContain('Example stat header line');
  });

  it('does not hand unrelated or viewer-relative descriptors to the timeline', async () => {
    mockStatDetail.mockResolvedValue({ ...exampleDetail, feedDescriptor: 'following' });
    const renderer = await render();
    await shows(renderer, catalogText('topicContext.stat.noPosts'));
    expect(mockFeed).not.toHaveBeenCalled();
  });

  it('labels the empty reports section separately from unavailable posts', async () => {
    mockStatDetail.mockResolvedValue({ ...exampleDetail, hasReports: true });
    mockReports.mockResolvedValue([]);
    const renderer = await render();
    await shows(renderer, catalogText('topicContext.stat.reportsEmpty'));
    expect(texts(renderer)).toContain(catalogText('topicContext.stat.noPosts'));
  });

  it.each([
    ['..', 'stat'],
    ['topic', '/extra'],
    ['a'.repeat(65), 'stat'],
    ['topic', '%2e'],
  ])('opens no endpoint or retry action for an invalid path (%s, %s)', async (topicId, statId) => {
    const renderer = await render(topicId, statId);
    expect(texts(renderer)).toContain(catalogText('topicContext.stat.unavailable'));
    expect(mockStatDetail).not.toHaveBeenCalled();
    expect(renderer.root.findAllByType(Button)).toHaveLength(0);
  });
  it('shows a pending state, rejects mismatched results and retries only on request', async () => {
    let complete!: (value: unknown) => void;
    mockStatDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    const renderer = await render();
    expect(renderer.root.findAllByProps({ testID: 'feed-skeleton' }).length).toBeGreaterThan(0);
    await act(async () => complete({ ...exampleDetail, id: 'another-stat' }));
    await shows(renderer, catalogText('topicContext.stat.unavailable'));
    expect(mockStatDetail).toHaveBeenCalledTimes(1);
    mockStatDetail.mockResolvedValueOnce(exampleDetail);
    await act(async () => renderer.root.findByType(Button).props.onPress());
    await shows(renderer, 'Example stat header line');
    expect(mockStatDetail).toHaveBeenCalledTimes(2);
  });

  it('answers an unknown or switched-off stat with a plain unavailable message', async () => {
    mockStatDetail.mockRejectedValue(new Error('404'));
    const renderer = await render();

    await shows(renderer, catalogText('topicContext.stat.unavailable'));
  });
});

const shows = (renderer: TestRenderer.ReactTestRenderer, text: string) =>
  waitUntil(() => texts(renderer).includes(text), `"${text}" on screen`);
