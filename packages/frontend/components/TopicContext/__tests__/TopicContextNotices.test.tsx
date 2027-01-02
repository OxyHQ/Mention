import '@/test-support/nativeBloomMotion';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { exampleNotice } from '@/test-support/topicContext';
import { TopicContextNotices } from '../TopicContextNotices';

const mockUseTopicContext = jest.fn();

jest.mock('@/hooks/useTopicContext', () => ({
  useTopicContext: (...args: unknown[]) => mockUseTopicContext(...args),
}));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);
jest.mock('@/lib/navigation/router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}));

function render() {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <TopicContextNotices surface="search" query="example-term" />
      </BloomThemeProvider>,
    );
  });
  return renderer;
}

const cards = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root.findAllByProps({ testID: `topic-context-${exampleNotice.id}` });

beforeEach(() => {
  mockUseTopicContext.mockReset();
});

describe('TopicContextNotices', () => {
  it('renders nothing when no topic applies', () => {
    mockUseTopicContext.mockReturnValue([]);
    expect(cards(render())).toHaveLength(0);
    expect(mockUseTopicContext).toHaveBeenCalledWith({
      surface: 'search',
      query: 'example-term',
      hashtag: undefined,
    });
  });

  it('shows every notice that applies', () => {
    mockUseTopicContext.mockReturnValue([exampleNotice]);
    expect(cards(render()).length).toBeGreaterThan(0);
  });
});
