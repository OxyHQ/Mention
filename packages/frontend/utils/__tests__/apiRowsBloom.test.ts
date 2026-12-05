import { feedRow } from '@/Sources/MentionNative/ApiRows.bloom';
import { formatTimeAgo } from '../dateUtils';

// The native rows (Home's and a profile's) cut a body with MentionCore's linkifyRuns and write the
// age with MentionCore's timeAgo: a `[@Label](target)` mention draws as its linked `@Label`, never
// as raw markup (also where the 280-character preview cuts it), and an age past a week reads as
// formatTimeAgo writes it ("2mo"), not as a date.
const NOW = Date.parse('2026-12-03T18:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
type Post = Parameters<typeof feedRow>[0];
const row = (text: string, createdAt = new Date(NOW).toISOString()) =>
  feedRow({ id: 'p', content: { text }, metadata: { createdAt } } as Post, new Date(NOW));

describe('MentionNative rows', () => {
  it('links a mention written as markup, as PostContentText does', () => {
    const drawn = row('Mention [@Oxy](oxy) by [@Mention](mention), #bloom');
    expect(drawn.runs.map((r) => r.text).join('')).toBe('Mention @Oxy by @Mention, #bloom');
    expect(drawn.runs.filter((r) => r.kind === 'route').map((r) => r.text)).toEqual([
      '@Oxy',
      '@Mention',
      '#bloom',
    ]);
  });

  it('cuts a long body by visible characters, never inside raw markup', () => {
    const drawn = row(`${'a'.repeat(270)} [@Clarity](clarity) and more after it`);
    const text = drawn.runs.map((r) => r.text).join('');
    expect(text).not.toContain('[@');
    // 270 + 1 + 8 (`@Clarity`) + 1 = 280 visible characters, then the ellipsis.
    expect(text).toBe(`${'a'.repeat(270)} @Clarity … Read more`);
    expect(drawn.runs.at(-1)?.kind).toBe('more');
  });

  it('writes an age past a week as formatTimeAgo does', () => {
    jest.useFakeTimers({ now: NOW });
    try {
      for (const days of [3, 8, 65, 400]) {
        const createdAt = new Date(NOW - days * DAY).toISOString();
        expect(row('hi', createdAt).time).toBe(formatTimeAgo(createdAt));
      }
    } finally {
      jest.useRealTimers();
    }
  });
});
