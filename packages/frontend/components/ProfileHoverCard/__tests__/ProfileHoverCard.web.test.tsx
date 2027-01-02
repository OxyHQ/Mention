import { Text } from 'react-native';
import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('@oxy.so/bloom/hover-card', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const Presence = React.createContext(false);
  return {
    HoverCard: ({ children, ...props }: { children: ReactNode; open: boolean }) =>
      React.createElement(
        'Hover',
        props,
        React.createElement(Presence.Provider, { value: props.open }, children),
      ),
    HoverCardTrigger: 'Anchor',
    // Bloom owns the exit animation. Model its settled state only.
    HoverCardPresence: ({ children }: { children: ReactNode }) =>
      React.useContext(Presence) ? children : null,
  };
});
const mockLoad = jest.fn();
jest.mock('../ProfilePreview', () => {
  mockLoad();
  return {
    __esModule: true,
    default: (props: object) => jest.requireActual('react').createElement('Preview', props),
  };
});

const previous = Object.getOwnPropertyDescriptor(window, 'matchMedia');
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: () => ({ matches: true }),
});
const { ProfileHoverCard } = jest.requireActual<typeof import('../index.web')>('../index.web');
if (previous) Object.defineProperty(window, 'matchMedia', previous);
else Reflect.deleteProperty(window, 'matchMedia');

it('shares a relay group across byline anchors and loads a single panel only when opened', async () => {
  let tree!: ReactTestRenderer;
  const openProfile = jest.fn();
  act(() => {
    tree = create(
      <>
        <ProfileHoverCard username="River@Remote.test" onPress={openProfile}>
          <Text>River</Text>
        </ProfileHoverCard>
        <ProfileHoverCard username="river@remote.test">
          <Text>Handle</Text>
        </ProfileHoverCard>
        <ProfileHoverCard username="lake">
          <Text>Lake</Text>
        </ProfileHoverCard>
        <ProfileHoverCard username="disabled" disable>
          <Text>Disabled</Text>
        </ProfileHoverCard>
        <ProfileHoverCard>
          <Text>Unknown</Text>
        </ProfileHoverCard>
      </>,
    );
  });
  const find = (name: string) => tree.root.findAll((node) => String(node.type) === name);
  const [first] = find('Hover');
  expect(find('Hover').map((node) => node.props.groupId)).toEqual([
    'profile:river@remote.test',
    'profile:river@remote.test',
    'profile:lake',
  ]);
  expect(find('Anchor')).toHaveLength(3);
  expect(mockLoad).not.toHaveBeenCalled();
  expect(find('Preview')).toHaveLength(0);
  const pointer = first.findByProps({ accessible: false, focusable: false });
  expect(pointer.props).toMatchObject({ accessible: false, focusable: false });
  act(() => pointer.props.onPress());
  expect(openProfile).toHaveBeenCalledTimes(1);
  await act(async () => first.props.onOpenChange(true));
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(first.props.open).toBe(true);
  expect(find('Preview')).toHaveLength(1);
  const [panel] = find('Preview');
  expect(panel.props.username).toBe('River@Remote.test');
  act(() => panel.props.onNavigate());
  expect(first.props.open).toBe(false);
  expect(find('Preview')).toHaveLength(0);
  await act(async () => find('Hover')[1].props.onOpenChange(true));
  expect(find('Preview').map((node) => node.props.username)).toEqual(['river@remote.test']);
  expect(mockLoad).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
