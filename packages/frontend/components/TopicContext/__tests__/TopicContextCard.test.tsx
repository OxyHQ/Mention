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

function render(topic = exampleNotice, onDismiss = jest.fn()) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <TopicContextCard topic={topic} onDismiss={onDismiss} />
      </BloomThemeProvider>,
    );
  });
  return { renderer, onDismiss };
}

const texts = (renderer: TestRenderer.ReactTestRenderer) =>
  renderer.root
    .findAll((node) => String(node.type) === 'Text')
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');

describe('TopicContextCard', () => {
  it('is marked as context from Mention, in a labelled region', () => {
    const { renderer } = render();
    expect(texts(renderer)).toContain(catalogText('topicContext.label'));
    const region = renderer.root.findAllByProps({ role: 'region' })[0];
    expect(region?.props['aria-label']).toBe(catalogText('topicContext.label'));
  });

  it('shows the configured title, text, stats and as-of date', () => {
    const { renderer } = render();
    const shown = texts(renderer);
    expect(shown).toContain('Example topic');
    expect(shown).toContain('Example body text.');
    expect(shown).toContain('Example stat');
    expect(shown).toContain('1.2K');
    // A string value is shown exactly as configured.
    expect(shown).toContain('1,2 M');
    expect(shown).toContain(catalogText('topicContext.asOf', { date: 'January 2, 2026' }));
  });

  it('exposes each stat as a link to its own screen', () => {
    const { renderer } = render();
    expect(renderer.root.findAllByProps({ accessibilityRole: 'link' }).length).toBeGreaterThan(0);
  });

  it('lists its sources as external links under a Sources heading', () => {
    const { renderer } = render();
    expect(texts(renderer)).toContain(catalogText('topicContext.sources'));
    const link = renderer.root.findAllByProps({ href: 'https://example.org/source' })[0];
    expect(link?.props.target).toBe('_blank');
  });

  it('shows an attributed line together with its source link', () => {
    const { renderer } = render();
    const [statement] = renderer.root.findAllByProps({ testID: 'topic-context-statement' });
    expect(statement).toBeDefined();
    expect(texts(renderer)).toContain('According to the Example Panel, example claim.');
    const link = statement?.findAllByProps({ href: 'https://example.org/report.pdf' })[0];
    expect(link?.props.target).toBe('_blank');
  });

  it('dismisses through a labelled button', () => {
    const { renderer, onDismiss } = render();
    const dismiss = renderer.root.findAllByProps({
      accessibilityLabel: catalogText('topicContext.dismiss'),
    })[0];
    expect(dismiss).toBeDefined();
    act(() => dismiss?.props.onPress());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("offers the NGO's own donation page, with the note that Mention handles no money", () => {
    const { renderer } = render();
    const shown = texts(renderer);
    expect(shown).toContain(catalogText('topicContext.donate.heading'));
    expect(shown).toContain(catalogText('topicContext.donate.note'));
    const donate = renderer.root.findAllByProps({ href: 'https://example.org/donate' })[0];
    expect(donate?.props.target).toBe('_blank');
    expect(donate?.props.accessibilityLabel).toContain('Example NGO');
  });

  it('renders no donation section, stats or sources when none are configured', () => {
    const { renderer } = render({
      ...exampleNotice,
      stats: [],
      donations: [],
      sources: [],
      statements: undefined,
      title: undefined,
      asOf: undefined,
    });
    const shown = texts(renderer);
    expect(shown).not.toContain(catalogText('topicContext.donate.heading'));
    expect(shown).not.toContain(catalogText('topicContext.sources'));
    expect(renderer.root.findAllByProps({ testID: 'topic-context-donations' })).toHaveLength(0);
    expect(shown).toEqual([catalogText('topicContext.label'), 'Example body text.']);
  });
});
