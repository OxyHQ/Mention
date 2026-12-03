import type { ReactNode } from 'react';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import TestRenderer, { act } from 'react-test-renderer';
import { catalogText } from '@/test-support/catalog';
import { exampleNotice } from '@/test-support/topicContext';
import { TopicContextCard } from '../TopicContextCard';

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

  it('shows no sources, donations or control to close it', () => {
    const renderer = render();
    expect(renderer.root.findAllByProps({ href: 'https://example.org/source' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ href: 'https://example.org/donate' })).toHaveLength(0);
    // Everything that can be pressed goes somewhere; nothing closes the notice.
    expect(renderer.root.findAllByProps({ accessibilityRole: 'button' })).toHaveLength(0);
  });
});
