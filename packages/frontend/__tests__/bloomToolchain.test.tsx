import { toElement } from '@oxy.so/bloom-language';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import TestRenderer, { act } from 'react-test-renderer';

import { ToolchainProbe } from '@/test-support/bloom/ToolchainProbe.bloom';

/**
 * Bloom's own language in Mention's toolchain. A `.bloom` module compiles under the unit config
 * through `test-support/bloomTransform.js` (the compiler, then Expo's transform, as Metro does
 * for the app), its declarations come from `bloom-lang-dts` (`bun run typecheck`), and its view
 * renders and keeps its state like any other.
 */

function texts(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => typeof node.type === 'string' && node.props.children !== undefined)
    .flatMap((node) => [node.props.children].flat())
    .filter((child): child is string => typeof child === 'string');
}

describe('a .bloom module in the toolchain', () => {
  it('compiles, renders its parameter and keeps its state', () => {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <BloomThemeProvider fonts={false}>
          {toElement(ToolchainProbe({ name: 'Mention' }))}
        </BloomThemeProvider>,
      );
    });
    if (!renderer) throw new Error('the probe did not render');
    expect(texts(renderer)).toEqual(expect.arrayContaining(['Hello, Mention', 'Tapped 0']));

    const button = renderer.root.find(
      (node) =>
        typeof node.props.onPress === 'function' && node.props.accessibilityRole === 'button',
    );
    act(() => button.props.onPress());
    expect(texts(renderer)).toContain('Tapped 1');
  });
});
