import { openBrowserAsync } from 'expo-web-browser';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { RightBarFooter } from '../RightBarFooter.bloom';
import { toElement } from '@oxy.so/bloom-language/core';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';

/**
 * The rail's footer, TS-free so the same file draws on React and with no React: Oxy's pages
 * about Mention, each opened outside the app, then the credit line. The product names are
 * never translated.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? '',
  }),
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn().mockResolvedValue({}) }));

function render(): TestRenderer.ReactTestRenderer {
  let tree: TestRenderer.ReactTestRenderer | null = null;
  act(() => {
    tree = TestRenderer.create(
      <BloomThemeProvider fonts={false}>{toElement(RightBarFooter())}</BloomThemeProvider>,
    );
  });
  if (!tree) throw new Error('the footer did not render');
  return tree;
}

type Node = TestRenderer.ReactTestInstance;

const texts = (root: Node) =>
  root.findAllByType(Text).map((node) => [node.props.children].flat().join(''));

it('names the legal pages and other footer links, then the credit line', () => {
  const shown = texts(render().root);
  for (const label of [
    'About',
    'Terms of Service',
    'Privacy Policy',
    'Oxy Terms',
    'Cookies',
    'Oxy',
    'CrowdSource',
  ]) {
    expect(shown).toContain(label);
  }
  expect(shown).toContain('Made with ❤️ in the 🌎 by Oxy™.');
});

it('opens each page at its address', () => {
  const open = jest.mocked(openBrowserAsync);
  const tree = render();
  for (const [label, url] of [
    ['About', 'https://oxy.so/mention'],
    ['Terms of Service', 'https://oxy.so/transparency/legal/mention-terms/'],
    ['Privacy Policy', 'https://oxy.so/transparency/legal/mention-privacy/'],
    ['Oxy Terms', 'https://oxy.so/company/transparency/policies/terms-of-service'],
    ['Cookies', 'https://oxy.so/company/transparency/policies/cookies'],
    ['Oxy', 'https://oxy.so/'],
    ['CrowdSource', 'https://crowdsource.oxy.so/'],
  ] as const) {
    open.mockClear();
    const link = tree.root
      .findAllByType(Text)
      .find((node) => node.props.role === 'link' && node.props.children === label);
    expect(link).toBeDefined();
    act(() => link?.props.onPress({ stopPropagation: jest.fn() }));
    expect(open).toHaveBeenCalledWith(url);
  }
});
