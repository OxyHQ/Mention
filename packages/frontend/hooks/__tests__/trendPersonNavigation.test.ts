import type { Trend } from '@/interfaces/Trend';
import { buildTrendUrl, trendPersonHandle } from '../useTrendNavigation';

jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://mention.test' }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/utils/feedTelemetry', () => ({ reportTrendEvent: jest.fn() }));

const base: Trend = {
  id: 't1',
  type: 'person',
  text: 'oxy-account-1',
  displayName: 'Ada Lovelace',
  volume: 12,
  momentum: 0.8,
  rank: 1,
  direction: 'up',
} as unknown as Trend;

const ada = { id: 'oxy-account-1', username: 'ada', name: { displayName: 'Ada Lovelace' } };

describe('a person trend opens the profile, never a term feed', () => {
  it('reads the handle from the account the server sent with the row', () => {
    expect(trendPersonHandle({ ...base, actors: [ada] } as unknown as Trend)).toBe('ada');
    expect(buildTrendUrl({ ...base, actors: [ada] } as unknown as Trend)).toBe(
      'https://mention.test/@ada',
    );
  });

  it('has no profile to open without the account behind it, rather than opening the id as a term', () => {
    expect(trendPersonHandle(base)).toBeNull();
    // A different account in the row is not the person's.
    expect(
      trendPersonHandle({ ...base, actors: [{ ...ada, id: 'someone-else' }] } as unknown as Trend),
    ).toBeNull();
  });

  it('leaves every other trend on its term feed', () => {
    const term = { ...base, type: 'topic', text: 'orioles' } as unknown as Trend;
    expect(trendPersonHandle(term)).toBeNull();
    expect(buildTrendUrl(term)).toBe('https://mention.test/t/orioles');
  });
});
