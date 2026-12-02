import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { exampleNotice } from '@/test-support/topicContext';
import { TopicContextNotices } from '../TopicContextNotices';

const mockUseTopicContext = jest.fn();
const mockDismissal = jest.fn();

jest.mock('@/hooks/useTopicContext', () => ({
  useTopicContext: (...args: unknown[]) => mockUseTopicContext(...args),
}));
jest.mock('../useTopicContextDismissal', () => ({
  useTopicContextDismissal: (...args: unknown[]) => mockDismissal(...args),
}));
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
  mockDismissal.mockReset();
});

describe('TopicContextNotices', () => {
  it('renders nothing when no topic applies — every case while the feature is off', () => {
    mockUseTopicContext.mockReturnValue([]);
    expect(cards(render())).toHaveLength(0);
    expect(mockUseTopicContext).toHaveBeenCalledWith({
      surface: 'search',
      query: 'example-term',
      hashtag: undefined,
    });
  });

  it('shows a notice that has not been dismissed', () => {
    mockUseTopicContext.mockReturnValue([exampleNotice]);
    mockDismissal.mockReturnValue({ dismissed: false, dismiss: jest.fn() });
    expect(cards(render()).length).toBeGreaterThan(0);
    expect(mockDismissal).toHaveBeenCalledWith(exampleNotice.id, exampleNotice.contentVersion);
  });

  it('hides a dismissed notice, and one whose dismissal is still being read', () => {
    mockUseTopicContext.mockReturnValue([exampleNotice]);
    for (const dismissed of [true, undefined]) {
      mockDismissal.mockReturnValue({ dismissed, dismiss: jest.fn() });
      expect(cards(render())).toHaveLength(0);
    }
  });
});
