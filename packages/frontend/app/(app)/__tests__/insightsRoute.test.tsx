import { readdirSync } from 'node:fs';
import path from 'node:path';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * `/insights` is a route in Bloom's own language: the screen is `insights.bloom`, and
 * `insights.tsx` beside it is the route Expo Router finds (its discovery matches `.[tj]sx?` only).
 */

jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
// The dashboard boundary is a Bloom view; it is drawn as a host here.
jest.mock('@/components/insights/LazyInsightsView.bloom', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  const { Embed } = jest.requireActual<typeof import('@oxy.so/bloom-language/core')>(
    '@oxy.so/bloom-language/core',
  );
  return { LazyInsightsView: () => Embed(createElement('LazyInsightsView')) };
});
// The screen's chrome is Bloom's own; it is drawn as a host here so its props can be read.
jest.mock('@oxy.so/bloom/screen', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  return {
    Screen: ({
      header,
      children,
      ...props
    }: {
      header: React.ReactNode;
      children: React.ReactNode;
    }) => createElement('Screen', props, createElement('ScreenHeader', null, header), children),
  };
});
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));

import InsightsRoute from '../insights';

function render(): TestRenderer.ReactTestRenderer {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <BloomThemeProvider fonts={false}>
        <InsightsRoute />
      </BloomThemeProvider>,
    );
  });
  return tree;
}

it('is a route: its default export is a component', () => {
  expect(typeof InsightsRoute).toBe('function');
});

it('draws the SEO tags, the floating header and the dashboard', () => {
  const tree = render();

  const seo = tree.root.findByType('SEO' as never);
  expect(seo.props.title).toBe('Insights - Mention');
  expect(seo.props.description).toBe(
    'View analytics and insights about your posts and engagement on Mention.',
  );

  const screen = tree.root.findByType('Screen' as never);
  expect(screen.props.scroll).toBe('auto');

  const header = tree.root.findByType('PageHeader' as never);
  expect(header.props.title).toBe('Insights');
  expect(header.props.presentation).toBe('floating');
  expect(header.props.backLabel).toBe('Back');

  expect(screen.findAllByType('LazyInsightsView' as never)).toHaveLength(1);
});

it('leaves no `.bloom` under app/ without the route file Expo Router finds', () => {
  const appDir = path.resolve(__dirname, '../..');
  const files = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [full];
    });
  })(appDir);
  const unrouted = files
    .filter((file) => file.endsWith('.bloom'))
    .filter((file) => !files.includes(file.replace(/\.bloom$/, '.tsx')))
    .map((file) => path.relative(appDir, file));
  expect(unrouted).toEqual([]);
  expect(files).toContain(path.join(appDir, '(app)/insights.bloom'));
});
