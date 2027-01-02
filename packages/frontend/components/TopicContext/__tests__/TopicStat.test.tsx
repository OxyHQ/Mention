import '@/test-support/nativeBloomMotion';
import type { ReactNode } from 'react';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { exampleDetail } from '@/test-support/topicContext';
import { formatTopicDate } from '../formatTopicDate';
import { TopicStatHeader } from '../TopicStatHeader';

jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);
jest.mock('@/lib/navigation/router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}));

function render(element: React.ReactElement) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>{element}</BloomThemeProvider>,
    );
  });
  return renderer;
}

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');

describe('TopicStatHeader', () => {
  it('shows the configured attribution line as the heading', () => {
    const renderer = render(<TopicStatHeader detail={exampleDetail} />);
    const heading = renderer.root.findAllByProps({ role: 'heading' })[0];
    expect(heading?.props['aria-level']).toBe(1);
    expect(texts(renderer)).toContain('Example stat header line');
  });

  it('falls back to the figure and its label without one', () => {
    const renderer = render(
      <TopicStatHeader detail={{ ...exampleDetail, headerText: undefined, value: '1,2 M' }} />,
    );
    expect(texts(renderer)).toContain('1,2 M Example stat');
  });

  it.each(['breakdown as of Jan 1, 2026', 'projected through 2027, published 1 Jan 2026'])(
    'keeps the source and date once, including the qualifier %s',
    (period) => {
      const headerText = `12 examples · Example Org · ${period}`;
      const renderer = render(<TopicStatHeader detail={{ ...exampleDetail, headerText }} />);
      expect(texts(renderer)).toContain('12 examples');
      expect(texts(renderer)).toContain(period);
      expect(texts(renderer).join(' ')).not.toContain('January 1, 2026');
      expect(renderer.root.findAllByProps({ accessibilityLabel: headerText })).not.toHaveLength(0);
      expect(renderer.root.findAllByProps({ href: exampleDetail.sourceUrl })).not.toHaveLength(0);
    },
  );

  it.each(['Other source · 1 Jan 2026', 'Example Org · 11 Jan 2026', 'Example Org · preliminary'])(
    'preserves independent attribution when the metadata differs: %s',
    (suffix) => {
      const headerText = `A separate note · ${suffix}`;
      const renderer = render(<TopicStatHeader detail={{ ...exampleDetail, headerText }} />);
      expect(texts(renderer)).toContain(headerText);
      expect(texts(renderer)).toContain(
        catalogText('topicContext.asOf', { date: 'January 1, 2026' }),
      );
    },
  );

  it('links to the source and states the as-of date', () => {
    const renderer = render(<TopicStatHeader detail={exampleDetail} />);
    const link = renderer.root.findAllByProps({ href: 'https://example.org/stat' })[0];
    expect(link?.props.target).toBe('_blank');
    expect(texts(renderer)).toContain(
      catalogText('topicContext.asOf', { date: 'January 1, 2026' }),
    );
  });
});

describe('formatTopicDate', () => {
  it('formats the day itself in the reader’s language, whatever the time zone', () => {
    expect(formatTopicDate('2026-01-01', 'en')).toBe('January 1, 2026');
    expect(formatTopicDate('2026-01-01', 'es')).toBe('1 de enero de 2026');
  });

  it('survives a language tag it does not know and a malformed date', () => {
    expect(formatTopicDate('2026-01-01', 'not a tag')).toMatch(/2026/);
    expect(formatTopicDate('nope', 'en')).toBe('nope');
  });
});
