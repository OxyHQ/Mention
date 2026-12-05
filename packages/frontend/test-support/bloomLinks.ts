import { act, type ReactTestInstance } from 'react-test-renderer';

/**
 * The Bloom language's inline links (`Text(…).link(href)`) under `root`: each one's label and a
 * press. Off the web a link is a `Text` with the `link` role whose press opens its href through
 * Bloom's `openExternal` (`@oxy.so/bloom/hooks`), so a test mocks that to see where it goes.
 */
export function bloomLinks(root: ReactTestInstance): { label: string; press: () => void }[] {
  return root
    .findAll((node) => typeof node.type === 'string' && node.props.role === 'link')
    .map((node) => ({
      label: node.children.filter((child) => typeof child === 'string').join(''),
      press: () => {
        act(() => node.props.onPress({ stopPropagation() {} }));
      },
    }));
}
