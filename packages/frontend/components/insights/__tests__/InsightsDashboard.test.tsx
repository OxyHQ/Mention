import { isValidElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import type { HydratedPost } from '@mention/shared-types';
import type { AccountInsights, EngagementRatios } from '@/services/insightsService';
import { InsightsDashboard, type InsightsDashboardProps } from '../InsightsDashboard.bloom';

/**
 * The account Insights dashboard, per tab: what each tab draws, and that the
 * rows handed to Bloom's chart cards carry React elements, not language nodes
 * (a language view inside a TS object literal is not converted on its own).
 */

const mockPush = jest.fn();
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
// The chart cards draw as host elements: their gestures and animations are Bloom's to test,
// and the props they receive are what this view decides.
jest.mock('@oxy.so/bloom/chart-cards', () => ({
  ...jest.requireActual('@oxy.so/bloom/chart-cards'),
  BarListCard: 'BarListCard',
  ChartCardSurface: 'ChartCardSurface',
  ChartHeadline: 'ChartHeadline',
  LineChartCard: 'LineChartCard',
  HeatmapChartCard: 'HeatmapChartCard',
  StageBarsCard: 'StageBarsCard',
  SleepScoreCard: 'SleepScoreCard',
  StepsCard: 'StepsCard',
  Sparkline: 'Sparkline',
  ChartStatTiles: 'ChartStatTiles',
  RadarChartCard: 'RadarChartCard',
  ContributionsCard: 'ContributionsCard',
}));
// The period picker's segmented control needs a gesture root; its options are what matter here.
jest.mock('@oxy.so/bloom/segmented-control', () => ({
  ...jest.requireActual('@oxy.so/bloom/segmented-control'),
  SegmentedControl: 'SegmentedControl',
  SegmentedControlItem: 'SegmentedControlItem',
  SegmentedControlItemText: 'SegmentedControlItemText',
}));
jest.mock('@/components/Feed/PostItem', () => {
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ post }: { post: { id: string } }) => <Text>{`post ${post.id}`}</Text>,
  };
});

const stats: AccountInsights = {
  period: { startDate: '2026-10-12T00:00:00Z', endDate: '2026-10-18T00:00:00Z', days: 7 },
  overview: {
    totalPosts: 4,
    totalViews: 1200,
    totalInteractions: 90,
    engagementRate: 7.5,
    averageEngagementPerPost: 22.5,
  },
  interactions: { likes: 50, replies: 20, boosts: 12, shares: 8 },
  dailyBreakdown: [
    { date: '2026-10-12', views: 300, likes: 10, replies: 5, boosts: 2, interactions: 17 },
    { date: '2026-10-14', views: 500, likes: 30, replies: 10, boosts: 6, interactions: 46 },
    { date: '2026-10-18', views: 400, likes: 10, replies: 5, boosts: 4, interactions: 19 },
  ],
  topPosts: [
    {
      postId: 'p1',
      views: 500,
      likes: 30,
      replies: 10,
      boosts: 6,
      engagement: 46,
      createdAt: '2026-10-14T10:00:00Z',
    },
  ],
  postsByType: { text: 3, image: 1 },
};

const engagementRatios: EngagementRatios = {
  period: stats.period,
  ratios: { engagementRate: 7.5, likeRate: 4.2, replyRate: 1.7, boostRate: 1, shareRate: 0.7 },
  averages: { viewsPerPost: 300, engagementPerPost: 22.5 },
  totals: {
    posts: 4,
    views: 1200,
    interactions: 90,
    likes: 50,
    replies: 20,
    boosts: 12,
    shares: 8,
  },
} as EngagementRatios;

const topPostsData = [{ id: 'p1' }] as HydratedPost[];

async function render(overrides: Partial<InsightsDashboardProps> = {}) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      toElement(
        InsightsDashboard({
          stats,
          engagementRatios,
          topPostsData,
          selectedPeriod: 7,
          handlePeriodChange: jest.fn(),
          activeTab: 'overview',
          isFetching: false,
          ...overrides,
        }),
      ),
    );
  });
  return renderer;
}

function hasTestID(renderer: TestRenderer.ReactTestRenderer, id: string) {
  return renderer.root.findAll((node) => node.props.testID === id).length > 0;
}

function texts(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => typeof node.props.children === 'string')
    .map((node) => node.props.children as string);
}

describe('InsightsDashboard', () => {
  beforeEach(() => mockPush.mockClear());

  it('draws the overview: the summary, the interactions with their icons as elements, and the top posts', async () => {
    const renderer = await render();
    expect(hasTestID(renderer, 'insights-summary-grid')).toBe(true);
    expect(hasTestID(renderer, 'insights-posts-grid')).toBe(true);
    expect(texts(renderer)).toContain('post p1');

    // The strongest publication dates, by views then by interactions, as UTC short dates.
    const [byInteractions, byViews] = renderer.root.findByProps({ testID: 'insights-top-dates' })
      .props.tabs;
    expect(byViews.items.map((item: { label: string }) => item.label)).toEqual([
      'Oct 14',
      'Oct 18',
      'Oct 12',
    ]);
    expect(byInteractions.items.map((item: { value: number }) => item.value)).toEqual([46, 19, 17]);
    expect(texts(renderer)).toContain('Oct 12 – Oct 18 · UTC');

    const interactions = renderer.root
      .findAllByType('BarListCard' as never)
      .find((card) => card.props.title === 'insights.post.interactions');
    expect(interactions?.props.items.map((item: { label: string }) => item.label)).toEqual([
      'insights.post.likes',
      'insights.post.replies',
      'insights.post.reposts',
      'insights.post.shares',
    ]);
    for (const item of interactions?.props.items ?? [])
      expect(isValidElement(item.icon)).toBe(true);
  });

  it('opens the weekly recap for the viewer, and offers none for another account', async () => {
    const own = await render();
    const recap = own.root.findAll(
      (node) =>
        node.props.children === 'insights.weeklyRecap.title' &&
        typeof node.props.onPress === 'function',
    );
    expect(recap.length).toBeGreaterThan(0);
    act(() => recap[0].props.onPress());
    expect(mockPush).toHaveBeenCalledWith('/insights/weekly_recap');

    const channel = await render({ accountId: 'channel-1' });
    expect(texts(channel)).not.toContain('insights.weeklyRecap.title');
  });

  it('draws the engagement tab with per-post rows that keep their icons', async () => {
    const renderer = await render({ activeTab: 'engagement' });
    expect(hasTestID(renderer, 'insights-engagement-grid')).toBe(true);
    expect(hasTestID(renderer, 'insights-summary-grid')).toBe(false);

    const perPost = renderer.root
      .findAllByType('BarListCard' as never)
      .find((card) => card.props.title === 'insights.engagementPerPost');
    expect(perPost?.props.items.map((item: { value: number }) => item.value)).toEqual([
      12.5, 5, 3, 2,
    ]);
    for (const item of perPost?.props.items ?? []) expect(isValidElement(item.icon)).toBe(true);
  });

  it('draws the publishing tab', async () => {
    const renderer = await render({ activeTab: 'publishing' });
    expect(hasTestID(renderer, 'insights-publishing-grid')).toBe(true);
    expect(hasTestID(renderer, 'insights-engagement-grid')).toBe(false);
  });

  it('says the numbers are updating while a new period loads', async () => {
    const renderer = await render({ isFetching: true });
    expect(texts(renderer)).toContain('insights.updating');
  });
});
