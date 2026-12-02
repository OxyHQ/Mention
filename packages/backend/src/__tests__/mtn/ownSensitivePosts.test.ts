import { describe, expect, it } from 'vitest';
import { safetyFilter } from '../../mtn/feed/engine/filters';
import { negativePenalty } from '../../services/feed/ranking/signals/negativePenalty';

/**
 * A reader's own sensitive post stays in the feeds they chose, whether or not
 * they opted into other people's.
 */
const post = (oxyUserId: string) => ({ id: 'p', oxyUserId, metadata: { isSensitive: true } });
const ctx = { currentUserId: 'me', showSensitiveContent: false } as never;
const keeps = (owner: string, allowViewerPreference: boolean, context = ctx) =>
  safetyFilter.keep(post(owner) as never, context, { allowViewerPreference });

describe('the safety filter and the viewer’s own post', () => {
  it('keeps it where the definition honours the viewer’s preference', () => {
    expect(keeps('me', true)).toBe(true);
    expect(keeps('other', true)).toBe(false);
  });

  it('keeps it too where the definition ignores that preference, as a custom feed does', () => {
    expect(keeps('me', false)).toBe(true);
    expect(keeps('other', false)).toBe(false);
  });

  it('exempts nothing for a signed-out reader', () => {
    expect(keeps('', true, {} as never)).toBe(false);
  });

  it('is not zeroed by a ranked Following page', () => {
    expect(negativePenalty(post('me') as never, 'me', undefined)).toBe(1);
    expect(negativePenalty(post('other') as never, 'me', undefined)).toBe(0);
  });
});
