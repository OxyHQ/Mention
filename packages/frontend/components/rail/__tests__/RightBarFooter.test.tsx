import { Linking, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import { RightBarFooter } from '../RightBarFooter.bloom';
import { toElement } from '@oxy.so/bloom-language';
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

it('names the six pages, then the credit line', () => {
  const shown = texts(render().root);
  for (const label of ['About', 'Privacy', 'Terms', 'Cookies', 'Oxy', 'CrowdSource']) {
    expect(shown).toContain(label);
  }
  expect(shown).toContain('Made with ❤️ in the 🌎 by Oxy™.');
});

it('opens each page at its address', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const tree = render();
  const press = (label: string) =>
    act(() => {
      tree.root
        .findAll((node: Node) => Boolean(node.props.onPress) && texts(node).includes(label))[0]
        ?.props.onPress();
    });
  for (const [label, url] of [
    ['About', 'https://oxy.so/mention'],
    ['Privacy', 'https://oxy.so/company/transparency/policies/privacy'],
    ['Terms', 'https://oxy.so/company/transparency/policies/terms-of-service'],
    ['Cookies', 'https://oxy.so/company/transparency/policies/cookies'],
    ['Oxy', 'https://oxy.so/'],
    ['CrowdSource', 'https://crowdsource.oxy.so/'],
  ] as const) {
    open.mockClear();
    press(label);
    await act(async () => {});
    expect(open).toHaveBeenCalledWith(url);
  }
  open.mockRestore();
});
