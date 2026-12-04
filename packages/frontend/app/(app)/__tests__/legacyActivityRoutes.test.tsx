import TestRenderer, { act } from 'react-test-renderer';

const mockParams = { filter: 'likes', tag: ['one', 'two'] };

jest.mock('@/lib/navigation/router', () => ({
  Redirect: 'Redirect',
  useLocalSearchParams: () => mockParams,
}));

import LegacyNotificationInbox from '../notifications';
import LegacyPokes from '../notifications/pokes';
import LegacyPrivateMentions from '../notifications/private-mentions';

it.each([
  [LegacyNotificationInbox, '/activity'],
  [LegacyPokes, '/activity/pokes'],
  [LegacyPrivateMentions, '/activity/private-mentions'],
])('redirects %p to %s with the existing query', (LegacyRoute, pathname) => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<LegacyRoute />);
  });
  expect(tree.toJSON()).toMatchObject({
    type: 'Redirect',
    props: { href: { pathname, params: mockParams } },
  });
  act(() => tree.unmount());
});
