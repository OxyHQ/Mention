import type { AppDestination } from '@oxy.so/bloom/tab-pager';
import TestRenderer, { act } from 'react-test-renderer';

const mockAuth = {
  user: { id: 'viewer-a', username: 'reader' },
  isAuthResolved: true,
  canUsePrivateApi: true,
};
const mockSession = { activeSessionId: 'session-a' };
let mockScope: string;
let mockDestinations: AppDestination[];
let mockCanPost = true;

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  useOxy: () => mockSession,
}));
jest.mock('@oxy.so/bloom/tab-pager/expo-router', () => ({
  TabPagerProvider: ({
    navigationScopeKey,
    destinations,
  }: {
    navigationScopeKey: string;
    destinations: AppDestination[];
  }) => {
    mockScope = navigationScopeKey;
    mockDestinations = destinations;
    return null;
  },
}));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@oxy.so/bloom/hooks', () => ({ useHaptics: () => jest.fn() }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/hooks/useUnreadCount', () => ({ useUnreadCount: () => 0 }));
jest.mock('@/hooks/useCanPost', () => ({ useCanPost: () => mockCanPost }));
jest.mock('@/hooks/useCommunitiesPreview', () => ({ useCommunitiesPreview: () => false }));
jest.mock('@/components/settings/settingsRoutes', () => ({ requestSettings: jest.fn() }));

import { MentionNavigation } from '../MentionNavigation';

it('removes only the camera and write pages for a restricted account and restores them on clearance', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<MentionNavigation>{null}</MentionNavigation>);
  });
  const original = mockDestinations.map(({ name }) => name);
  expect(original).toEqual(expect.arrayContaining(['camera', 'write']));
  mockCanPost = false;
  act(() => tree.update(<MentionNavigation>{null}</MentionNavigation>));
  expect(mockDestinations.map(({ name }) => name)).toEqual(
    original.filter((name) => name !== 'write' && name !== 'camera'),
  );
  expect(mockDestinations.some(({ name }) => name === 'chat')).toBe(true);
  mockCanPost = true;
  act(() => tree.update(<MentionNavigation>{null}</MentionNavigation>));
  expect(mockDestinations.map(({ name }) => name)).toEqual(original);
  act(() => tree.unmount());
});

it('invalidates navigation transactions on a new session of the same viewer', () => {
  const mounted: { tree?: TestRenderer.ReactTestRenderer } = {};
  act(() => {
    mounted.tree = TestRenderer.create(<MentionNavigation>{null}</MentionNavigation>);
  });
  const tree = mounted.tree;
  if (!tree) throw new Error('Navigation fixture did not mount');
  expect(mockDestinations.find(({ name }) => name === 'clips')).toMatchObject({
    href: '/clips',
    label: 'videos.clips',
    bar: true,
  });
  expect(mockDestinations.find(({ name }) => name === 'watch')).toMatchObject({
    href: '/watch',
    label: 'sidebar.watch',
  });
  expect(mockDestinations.find(({ name }) => name === 'chat')).toMatchObject({
    href: '/chat',
    label: 'sidebar.chat',
  });
  const firstSession = mockScope;
  mockSession.activeSessionId = 'session-b';
  act(() => {
    tree.update(<MentionNavigation>{null}</MentionNavigation>);
  });
  expect(mockScope).not.toBe(firstSession);
  const secondSession = mockScope;
  act(() => {
    tree.update(<MentionNavigation>{null}</MentionNavigation>);
  });
  expect(mockScope).toBe(secondSession);
  mockAuth.canUsePrivateApi = false;
  act(() => {
    tree.update(<MentionNavigation>{null}</MentionNavigation>);
  });
  expect(mockScope).not.toBe(secondSession);
  act(() => tree.unmount());
});
