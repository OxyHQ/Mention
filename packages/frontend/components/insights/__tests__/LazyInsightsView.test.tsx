import { Suspense } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { AccountInsights } from '@/services/insightsService';
import LazyInsightsView, {
  LazyPostInsightsSheet,
  LazyWeeklyRecapContent,
} from '../LazyInsightsView';

const mockLoaded = jest.fn();
const mockDashboard = jest.fn(() => null);
const mockPost = jest.fn(() => null);
const mockWeekly = jest.fn(() => null);

jest.mock('@/components/loading/ContentSkeleton', () => ({ InsightsSkeleton: () => null }));
// The chart renderers import native Worklets. This test only loads the screen module.
jest.mock('@oxy.so/bloom/chart-cards', () => ({
  LineChartCard: jest.fn(),
  BarListCard: jest.fn(),
}));
jest.mock('../InsightsView', () => {
  mockLoaded();
  return { __esModule: true, default: mockDashboard };
});
jest.mock('../../Post/PostInsightsSheet', () => ({ __esModule: true, default: mockPost }));
jest.mock('../WeeklyRecapContent', () => ({ WeeklyRecapContent: mockWeekly }));

it('loads insights on demand and routes each screen to its own data', async () => {
  expect(mockLoaded).not.toHaveBeenCalled();
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<LazyInsightsView accountId="channel" />);
  });
  expect(mockLoaded).toHaveBeenCalledTimes(1);
  expect(mockDashboard).toHaveBeenCalledWith({ accountId: 'channel' }, undefined);
  expect(mockWeekly).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();

  const close = jest.fn();
  await act(async () => {
    tree.update(
      <Suspense fallback={null}>
        <LazyPostInsightsSheet postId="post" onClose={close} />
      </Suspense>,
    );
  });
  expect(mockPost).toHaveBeenCalledWith({ postId: 'post', onClose: close }, undefined);
  const recap = { stats: {} as AccountInsights, topPosts: [], summary: 'Week in review' };
  await act(async () => {
    tree.update(<LazyWeeklyRecapContent {...recap} />);
  });
  expect(mockWeekly).toHaveBeenCalledWith(recap, undefined);
  expect(mockLoaded).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});
