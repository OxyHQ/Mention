import TestRenderer, { act } from 'react-test-renderer';
import { Text, TouchableOpacity } from 'react-native';
import { OxyFaircoin } from '@oxy.so/bloom/icons/OxyFaircoin';
import { useTrendItemMenu } from '@/hooks/useTrendItemMenu';
import { buildTrendUrl, useTrendNavigation } from '@/hooks/useTrendNavigation';
import type { Trend } from '@/interfaces/Trend';
import { TrendItemRow } from '../TrendItemRow';

const mockPush = jest.fn();
const mockReport = jest.fn();
const mockShare = jest.fn();
const mockLoadPrice = jest.fn();
const mockPrice = jest.fn(() => null);

jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://fixture.invalid' }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/utils/feedTelemetry', () => ({
  reportTrendEvent: (event: unknown) => mockReport(event),
}));
jest.mock('@/utils/shareLink', () => ({ shareLink: (options: unknown) => mockShare(options) }));
jest.mock('@/stores/trendsStore', () => ({ useTrendsStore: () => jest.fn() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('@oxy.so/core', () => ({ getNormalizedUserHandle: jest.fn() }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { text: 'black' } }) }));
jest.mock('@oxy.so/bloom/skeleton', () => ({ Text: 'skeleton' }));
jest.mock('@oxy.so/bloom/chart-cards/sparkline', () => ({ Sparkline: 'chart' }));
jest.mock('@/components/ui/AccountAvatarGroup', () => ({ AccountAvatarGroup: 'avatars' }));
jest.mock('@/components/widgets/WidgetItemMenu', () => ({ WidgetItemMenu: 'menu' }));
jest.mock('@/components/Faircoin/Market', () => {
  mockLoadPrice();
  return { __esModule: true, default: mockPrice };
});

const trend: Trend = {
  id: 'cashtag:$fair',
  text: '$fair',
  displayName: '$FAIR',
  type: 'cashtag',
  authorCount: 15,
  volume: 1200,
  rank: 1,
  recId: 'batch',
  hashtag: '$fair',
  score: 1,
  description: '',
  momentum: 0,
  direction: 'flat',
  created_at: '',
};

function Row({ item }: { item: Trend }) {
  const { navigateToTrend } = useTrendNavigation();
  const getMenuActions = useTrendItemMenu();
  return (
    <TrendItemRow
      trend={item}
      getMenuActions={getMenuActions}
      onPress={(row) => navigateToTrend(row, 'explore', 1)}
    />
  );
}

it('loads a market only for a registered symbol and keeps its share link and activation identical', async () => {
  const ordinary: Trend = { ...trend, type: 'topic', text: 'fair', displayName: 'Fair' };
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Row item={ordinary} />);
  });
  const labels = () => renderer.root.findAllByType(Text).map((node) => node.props.children);
  expect(labels()).toEqual(['Trending · 15 people', 'Fair']);
  expect(mockLoadPrice).not.toHaveBeenCalled();
  expect(buildTrendUrl(ordinary)).toBe('https://fixture.invalid/t/fair');
  await act(async () => {
    renderer.update(<Row item={{ ...trend, text: '$unknown', displayName: '$UNKNOWN' }} />);
  });
  expect(labels()).toContain('$UNKNOWN');
  expect(mockLoadPrice).not.toHaveBeenCalled();
  expect(buildTrendUrl({ ...trend, text: '$unknown' })).toBe(
    'https://fixture.invalid/t/%24unknown',
  );
  await act(async () => {
    renderer.update(<Row item={trend} />);
  });
  expect(labels()).toEqual(['FairCoin · 1.2K posts', 'FAIR']);
  expect(renderer.root.findByType(OxyFaircoin)).toBeDefined();
  expect(renderer.root.findByProps({ accessibilityLabel: '$FAIR' })).toBeDefined();
  expect(mockPrice).toHaveBeenCalled();
  expect(mockLoadPrice).toHaveBeenCalledTimes(1);
  const menu = renderer.root.find((node) => String(node.type) === 'menu');
  expect(menu.props.label).toBe('$FAIR');
  const primary = renderer.root.findByType(TouchableOpacity);
  expect(primary.parent).toBe(menu.parent);
  act(() => menu.props.onShare());
  expect(mockPush).not.toHaveBeenCalled();
  act(() => primary.props.onPress());
  expect(mockPush).toHaveBeenCalledWith('/search?q=%24FAIR');
  expect(mockShare).toHaveBeenCalledWith(
    expect.objectContaining({ title: '$FAIR', url: 'https://fixture.invalid/search?q=%24FAIR' }),
  );
  expect(mockReport).toHaveBeenCalledWith({
    event: 'click',
    type: 'cashtag',
    surface: 'explore',
    recId: 'batch',
    rank: 1,
  });
  await act(async () => {
    renderer.update(<Row item={{ ...trend, volume: 0 }} />);
  });
  expect(labels()).toEqual(['FairCoin', 'FAIR']);
  act(() => renderer.unmount());
});
