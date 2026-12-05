import { timeAgo } from '@/Sources/MentionCore/TimeAgo.bloom';
import { formatTimeAgo } from '../dateUtils';

// MentionCore's TS-free age (a row's "· 2h" on Android) must read exactly as formatTimeAgo's short
// format on the web, past a week too: "2mo", then the date, never the month and day.
const NOW = Date.parse('2026-12-03T18:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const AGES: number[] = [
  -5 * MINUTE,
  0,
  4 * SECOND + 999,
  5 * SECOND,
  59 * SECOND + 999,
  MINUTE,
  59 * MINUTE,
  HOUR,
  23 * HOUR + 59 * MINUTE,
  DAY,
  6 * DAY,
  7 * DAY,
  29 * DAY + 23 * HOUR,
  30 * DAY,
  65 * DAY,
  359 * DAY,
  360 * DAY,
  800 * DAY,
];

describe('MentionCore timeAgo', () => {
  beforeAll(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it.each(AGES.map((age) => [age]))('an age of %d ms reads as formatTimeAgo', (age) => {
    const iso = new Date(NOW - age).toISOString();
    expect(timeAgo(iso, new Date(NOW))).toBe(formatTimeAgo(iso));
  });

  it('reads a missing or unreadable time as now, as formatTimeAgo does', () => {
    expect(timeAgo(undefined, new Date(NOW))).toBe('now');
    expect(timeAgo('not a date', new Date(NOW))).toBe(formatTimeAgo('not a date'));
  });

  it('writes past a week in months, not as the date', () => {
    expect(timeAgo(new Date(NOW - 65 * DAY).toISOString(), new Date(NOW))).toBe('2mo');
  });
});
