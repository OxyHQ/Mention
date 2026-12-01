/**
 * Every tree a suite that loads the Bloom language renders, under Bloom's theme
 * provider, as the app's root has it (`app/_layout.tsx`). The language's views paint their text, glyphs and fills
 * from the theme (`readThemePaint`), which throws outside a provider, where a
 * NativeWind `className` read nothing. A suite that renders its own
 * `BloomThemeProvider` nests inside this one, and its own wins.
 *
 * The provider is left out of what a suite reads: `toJSON()` drops its native
 * flex wrapper, and `root` is the instance of the element the suite rendered,
 * so a suite that reads the host tree or the instance tree sees the tree it
 * rendered. A suite that never loads the language (its paint module) renders
 * as it always did.
 */
jest.mock(
  require('node:path').join(
    require.resolve('@oxy.so/bloom-language/package.json'),
    '../src/paint.ts',
  ),
  () => {
    (globalThis as { mockBloomLanguagePaints?: boolean }).mockBloomLanguagePaints = true;
    return jest.requireActual(
      require('node:path').join(
        require.resolve('@oxy.so/bloom-language/package.json'),
        '../src/paint.ts',
      ),
    );
  },
);
jest.mock('react-test-renderer', () => {
  const actual = jest.requireActual<typeof import('react-test-renderer')>('react-test-renderer');
  const React = jest.requireActual<typeof import('react')>('react');
  const wrapperStyle = { flex: 1 };
  /** Marks where the suite's own element starts under the provider. */
  const MockThemeHostChild = ({ children }: { children?: React.ReactNode }) =>
    children as React.ReactElement;
  const wrap = (element: React.ReactNode) => {
    const { BloomThemeProvider } =
      jest.requireActual<typeof import('@oxy.so/bloom/theme')>('@oxy.so/bloom/theme');
    return React.createElement(BloomThemeProvider, {
      fonts: false,
      nativeWrapperStyle: wrapperStyle,
      children: React.createElement(MockThemeHostChild, null, element),
    });
  };
  const unwrap = (
    json: ReturnType<import('react-test-renderer').ReactTestRenderer['toJSON']>,
  ): ReturnType<import('react-test-renderer').ReactTestRenderer['toJSON']> => {
    if (!json || Array.isArray(json) || json.type !== 'View') return json;
    const style = json.props.style as unknown;
    if (!Array.isArray(style) || style[1] !== wrapperStyle) return json;
    const children = json.children ?? [];
    return (
      children.length === 1 ? children[0] : children.length === 0 ? null : children
    ) as ReturnType<import('react-test-renderer').ReactTestRenderer['toJSON']>;
  };
  const create: typeof actual.create = (element, options) => {
    if (!(globalThis as { mockBloomLanguagePaints?: boolean }).mockBloomLanguagePaints)
      return actual.create(element, options);
    const renderer = actual.create(wrap(element) as React.ReactElement, options);
    const update = renderer.update.bind(renderer);
    const toJSON = renderer.toJSON.bind(renderer);
    renderer.update = (next) => update(wrap(next) as React.ReactElement);
    renderer.toJSON = () => unwrap(toJSON());
    const root = Object.getOwnPropertyDescriptor(renderer, 'root');
    const readRoot = () => (root?.get ? root.get.call(renderer) : root?.value);
    Object.defineProperty(renderer, 'root', {
      configurable: true,
      get: () => {
        const host = readRoot().findByType(MockThemeHostChild);
        const [own, ...more] = host.children;
        return own !== undefined && typeof own !== 'string' && more.length === 0 ? own : host;
      },
    });
    return renderer;
  };
  const wrapped = { ...actual, create };
  return { __esModule: true, ...wrapped, default: wrapped };
});
