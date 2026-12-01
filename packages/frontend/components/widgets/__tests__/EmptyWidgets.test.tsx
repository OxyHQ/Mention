import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { LiveRoomsWidget } from '../LiveRoomsWidget';
import { toElement } from '@oxy.so/bloom-language/core';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { WhoToFollowWidget } from '../WhoToFollowWidget.bloom';

const mockLiveRoomsStore = jest.fn();
const mockUseRecommendations = jest.fn();

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  createTokenStyles: () => () => ({}),
  useTheme: () => ({ colors: { text: '#000', textSecondary: '#777' } }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'button' }));
jest.mock('@oxy.so/bloom/skeleton', () => ({
  Box: 'skeleton-box',
  Circle: 'skeleton-circle',
  Col: 'skeleton-col',
  Row: 'skeleton-row',
  Text: 'skeleton-text',
}));
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: 'text',
}));
jest.mock('@oxy.so/bloom/icons/RiBroadcastLine', () => ({ RiBroadcastLine: 'broadcast-icon' }));
jest.mock('@oxy.so/bloom/icons/RiCustomerServiceLine', () => ({
  RiCustomerServiceLine: 'service-icon',
}));
jest.mock('@/stores/liveRoomsStore', () => ({
  useLiveRoomsStore: () => mockLiveRoomsStore(),
}));
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => mockUseRecommendations(),
}));
jest.mock('@/hooks/useCachedUser', () => ({
  useUserById: () => null,
  useCachedUserSnapshot: () => null,
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: 'profile-card',
  ProfileCardSkeletonList: 'profile-card-skeleton-list',
}));
jest.mock('../BaseWidget', () => ({ BaseWidget: 'widget' }));
jest.mock('../WidgetItemMenu', () => ({ WidgetItemMenu: 'widget-item-menu' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@/utils/shareLink', () => ({ shareLink: jest.fn() }));
jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://mention.example' }));

let renderer: ReactTestRenderer | undefined;

function screen() {
  if (!renderer) throw new Error('EmptyWidgets test renderer is not mounted');
  return renderer;
}

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  jest.clearAllMocks();
});

it('omits live rooms when the settled result is empty or failed', () => {
  for (const result of [
    { rooms: [], hasFetched: true, error: null },
    { rooms: [], hasFetched: true, error: 'offline' },
  ]) {
    mockLiveRoomsStore.mockReturnValue({
      ...result,
      hiddenRoomIds: [],
      startPolling: jest.fn(() => 1),
      stopPolling: jest.fn(),
      hideRoom: jest.fn(),
    });
    act(() => {
      renderer = TestRenderer.create(<LiveRoomsWidget />);
    });
    expect(screen().toJSON()).toBeNull();
    act(() => renderer?.unmount());
    renderer = undefined;
  }
});

it('omits recommendations when the settled result has no users', () => {
  mockUseRecommendations.mockReturnValue({
    recommendations: [],
    isLoading: false,
    isError: true,
    refetch: jest.fn(),
  });
  act(() => {
    renderer = TestRenderer.create(toElement(WhoToFollowWidget()));
  });
  expect(screen().toJSON()).toBeNull();
});

it('keeps widgets visible while their initial results are loading', () => {
  mockLiveRoomsStore.mockReturnValue({
    rooms: [],
    hasFetched: false,
    error: null,
    hiddenRoomIds: [],
    startPolling: jest.fn(() => 1),
    stopPolling: jest.fn(),
    hideRoom: jest.fn(),
  });
  mockUseRecommendations.mockReturnValue({
    recommendations: [],
    isLoading: true,
    isError: false,
    refetch: jest.fn(),
  });

  act(() => {
    renderer = TestRenderer.create(<LiveRoomsWidget />);
  });
  expect(screen().toJSON()).not.toBeNull();
  act(() => renderer?.unmount());
  renderer = undefined;

  act(() => {
    // The loading skeleton is Bloom's, drawn in a theme.
    renderer = TestRenderer.create(
      <BloomThemeProvider>{toElement(WhoToFollowWidget())}</BloomThemeProvider>,
    );
  });
  // The provider may draw a host of its own: the widget itself is what must be there.
  expect(screen().root.findAllByType('widget' as never)).toHaveLength(1);
});
