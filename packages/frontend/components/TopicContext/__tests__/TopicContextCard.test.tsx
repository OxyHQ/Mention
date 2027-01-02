import '@/test-support/nativeBloomMotion';
import type { ReactNode } from 'react';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { StyleSheet, type TextStyle } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { exampleNotice } from '@/test-support/topicContext';
import { TopicContextCard } from '../TopicContextCard';

jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);
jest.mock('@/lib/navigation/router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}));

function render(topic = exampleNotice) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <TopicContextCard topic={topic} />
      </BloomThemeProvider>,
    );
  });
  return renderer;
}

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');

describe('TopicContextCard', () => {
  it('shows the short text, the stats as links and the date, in a labelled region', () => {
    const renderer = render();
    const shown = texts(renderer);
    expect(shown).toContain('Example body text.');
    expect(shown).toContain('1.2K');
    // A string value is shown exactly as configured.
    expect(shown).toContain('1,2 M');
    expect(shown).toContain(catalogText('topicContext.asOf', { date: 'January 2, 2026' }));
    expect(renderer.root.findAllByProps({ accessibilityRole: 'link' }).length).toBeGreaterThan(0);
    const region = renderer.root.findAllByProps({ role: 'region' })[0];
    expect(region?.props['aria-label']).toBe(catalogText('topicContext.label'));
  });

  it('shows no more than the first three stats', () => {
    const stats = ['one', 'two', 'three', 'four'].map((id) => ({ id, value: 1, label: id }));
    const shown = texts(render({ ...exampleNotice, stats }));
    expect(shown).toContain('three');
    expect(shown).not.toContain('four');
  });

  it('reduces an attributed claim to the link of its document', () => {
    const renderer = render();
    const shown = texts(renderer);
    expect(shown).toContain('Example Panel report');
    expect(shown).not.toContain('According to the Example Panel, example claim.');
    const link = renderer.root.findAllByProps({ href: 'https://example.org/report.pdf' })[0];
    expect(link?.props.target).toBe('_blank');
  });

  it('wraps long text inside the card instead of running past it', () => {
    const label = 'An example source label far too long to fit on one line of a narrow card';
    const renderer = render({
      ...exampleNotice,
      statements: [
        { text: 'Example claim.', source: { label, url: 'https://example.org/long' } },
        {
          text: 'Another claim.',
          source: { label: 'Second source', url: 'https://example.org/second' },
        },
      ],
    });
    // Every attributed claim gets its own link.
    expect(texts(renderer)).toContain('Second source');
    const textShowing = (content: string) =>
      renderer.root.find((node) => String(node.type) === 'Text' && node.children[0] === content);
    const style = (content: string) =>
      StyleSheet.flatten<TextStyle>(textShowing(content).props.style);

    expect(style(label)).toMatchObject({
      flexShrink: 1,
      minWidth: 0,
      whiteSpace: 'normal',
      overflowWrap: 'anywhere',
    });
    const link = renderer.root.findAllByProps({ href: 'https://example.org/long' })[0];
    expect(StyleSheet.flatten(link?.props.style)).toMatchObject({
      maxWidth: '100%',
      flexShrink: 1,
      minWidth: 0,
    });
    expect(textShowing(exampleNotice.body).props.className).toContain('max-w-full');
    expect(style('Example stat')).toMatchObject({ maxWidth: '100%' });
  });

  it.each(['javascript:alert(1)', '//example.org', 'https://user:pass@example.org'])(
    'does not make an unsafe source target actionable (%s)',
    (url) => {
      const renderer = render({
        ...exampleNotice,
        stats: [{ id: '..', label: 'Invalid stat', value: '1' }],
        statements: [{ text: 'Plain text', source: { label: 'Source label', url } }],
      });
      expect(texts(renderer)).toContain('Source label');
      expect(renderer.root.findAllByProps({ href: url })).toHaveLength(0);
      expect(renderer.root.findAllByProps({ accessibilityRole: 'link' })).toHaveLength(0);
    },
  );

  it('shows no sources, donations or control to close it', () => {
    const renderer = render();
    expect(renderer.root.findAllByProps({ href: 'https://example.org/source' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ href: 'https://example.org/donate' })).toHaveLength(0);
    // Everything that can be pressed goes somewhere; nothing closes the notice.
    expect(renderer.root.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
  });
});
