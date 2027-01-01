import TestRenderer, { act } from 'react-test-renderer';
import ProfileScreen from '@/components/ProfileScreen.web';
import type { ProfileTab } from '../types';

let mockProfile: Record<string, unknown>;
let mockLayoutPending: boolean;
const mockRedirect = jest.fn();
const mockTab = jest.fn();
jest.mock('../hooks/useProfileAccount', () => ({
  useProfileAccount: () => ({
    profileData: mockProfile,
    layoutPending: mockLayoutPending,
    handle: 'news',
    isFederated: false,
  }),
}));
jest.mock('@/lib/navigation/router', () => ({
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
}));
jest.mock('../LazyProfileTabs', () => ({
  ProfileTabs: ({ tab }: { tab: string }) => {
    mockTab(tab);
    return null;
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({ user: null }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockLayoutPending = true;
});

it.each([
  ['channel', 'standard', 'replies'],
  ['organization', 'publication', 'writers'],
] as const)(
  'keeps a direct %s link until the %s layout arrives',
  (kind, profileLayout, tab: ProfileTab) => {
    mockProfile = { id: 'news', kind, design: {} };
    let renderer!: TestRenderer.ReactTestRenderer;
    const page = () => <ProfileScreen username="@news" tab={tab} />;
    act(() => {
      renderer = TestRenderer.create(page());
    });
    expect(mockRedirect).not.toHaveBeenCalled();
    expect(mockTab).not.toHaveBeenCalled();
    mockLayoutPending = false;
    mockProfile = { ...mockProfile, design: { profileLayout } };
    act(() => renderer.update(page()));
    expect(mockTab).toHaveBeenCalledWith(tab);
    expect(mockRedirect).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  },
);

it('falls back to the canonical account only after a tab is known to be unavailable', () => {
  mockProfile = { id: 'news', kind: 'channel', design: {} };
  mockLayoutPending = false;
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ProfileScreen username="@news" tab="replies" />);
  });
  expect(mockRedirect).toHaveBeenCalledWith('/@news');
  expect(mockTab).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});
