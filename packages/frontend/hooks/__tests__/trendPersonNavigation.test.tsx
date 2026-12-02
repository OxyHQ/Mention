import TestRenderer, { act } from 'react-test-renderer';
import type { Trend } from '@/interfaces/Trend';
import { buildTrendUrl, trendPersonHandle, useTrendNavigation } from '../useTrendNavigation';

const mockPush = jest.fn();
const mockReport = jest.fn();
jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://mention.test' }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/utils/feedTelemetry', () => ({
  reportTrendEvent: (...args: unknown[]) => mockReport(...args),
}));

const ada = { id: 'oxy-account-1', username: 'ada', name: { displayName: 'Ada Lovelace' } };
const person = (actors?: unknown[]) =>
  ({
    id: 't1',
    type: 'person',
    text: 'oxy-account-1',
    displayName: 'Ada Lovelace',
    volume: 12,
    momentum: 0.8,
    rank: 1,
    direction: 'up',
    recId: 'rec-1',
    ...(actors ? { actors } : {}),
  }) as unknown as Trend;

/** Run the hook for real and hand back what it returns. */
function renderNavigation() {
  let api!: ReturnType<typeof useTrendNavigation>;
  function Probe() {
    api = useTrendNavigation();
    return null;
  }
  act(() => {
    TestRenderer.create(<Probe />);
  });
  return api;
}

beforeEach(() => jest.clearAllMocks());

describe('a person trend opens the profile, never a term feed', () => {
  it('reads the handle from the account the server sent with the row', () => {
    expect(trendPersonHandle(person([ada]))).toBe('ada');
    expect(buildTrendUrl(person([ada]))).toBe('https://mention.test/@ada');
  });

  it('has no profile to open without the account behind it, rather than opening the id as a term', () => {
    expect(trendPersonHandle(person())).toBeNull();
    expect(trendPersonHandle(person([{ ...ada, id: 'someone-else' }]))).toBeNull();
  });

  it('pushes the profile and counts the press', () => {
    renderNavigation().navigateToTrend(person([ada]), 'widget' as never, 2);
    expect(mockPush).toHaveBeenCalledWith('/@ada');
    expect(mockReport).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'click', type: 'person', rank: 2, recId: 'rec-1' }),
    );
  });

  it('does nothing when the row has no account behind it', () => {
    renderNavigation().navigateToTrend(person(), 'widget' as never);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('leaves every other trend on its term feed', () => {
    const term = { ...person(), type: 'topic', text: 'orioles' } as unknown as Trend;
    expect(buildTrendUrl(term)).toBe('https://mention.test/t/orioles');
    renderNavigation().navigateToTrend(term, 'widget' as never);
    expect(mockPush).toHaveBeenCalledWith('/t/orioles');
  });
});
