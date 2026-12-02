/** An account's note and when it is replaced. Every body is synthetic. */

import { describe, expect, it } from 'vitest';
import { assessAccount, noteIsDue, type HeldNote } from '../services/quality/accountNote';
import type { PostShape } from '../services/quality/postShape';

const shape = (over: Partial<PostShape> = {}): PostShape => ({
  body: 'A long enough sentence that somebody actually wrote about their own morning walk today',
  structured: false,
  hasImage: false,
  hasVideo: false,
  ...over,
});
const wordlessImage = shape({ body: '', hasImage: true });

describe('assessAccount', () => {
  it('counts a farm: its wordless pictures are the junk', () => {
    const reading = assessAccount([...Array.from({ length: 5 }, () => wordlessImage), shape()]);
    expect(reading).toEqual({ sample: 6, shortCaptionImages: 5, junk: 5 });
  });

  it('holds nothing against an artist who also writes', () => {
    const reading = assessAccount([
      wordlessImage,
      wordlessImage,
      ...Array.from({ length: 5 }, () => shape()),
    ]);
    expect(reading).toEqual({ sample: 7, shortCaptionImages: 2, junk: 0 });
  });

  it('judges no wordless picture of an account with too little to read', () => {
    expect(assessAccount([wordlessImage, wordlessImage])).toEqual({
      sample: 2,
      shortCaptionImages: 2,
      junk: 0,
    });
  });

  it('counts a post once however many rules it breaks, and never a short post for length', () => {
    const stuffed = shape({ body: '#one #two #three', hasImage: true });
    const farm = [stuffed, ...Array.from({ length: 5 }, () => wordlessImage)];
    expect(assessAccount(farm).junk).toBe(6);
    expect(assessAccount([shape({ body: 'yes' }), shape({ body: 'no' })]).junk).toBe(0);
  });
});

describe('noteIsDue', () => {
  const readAt = new Date('2026-12-10T12:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  const context = { revision: 1, readAt, renewAfterMs: 7 * day };
  const held = (ageMs: number, revision = 1): HeldNote => ({
    sample: 20,
    shortCaptionImages: 2,
    junk: 0,
    revision,
    reviewedAt: new Date(readAt.getTime() - ageMs),
  });

  it('is due with no note, and with one of other rules', () => {
    expect(noteIsDue(undefined, context)).toBe(true);
    expect(noteIsDue(held(0, 0), context)).toBe(true);
  });

  it('leaves a younger note alone, whatever the account now does', () => {
    expect(noteIsDue(held(0), context)).toBe(false);
    expect(noteIsDue(held(7 * day - 1), context)).toBe(false);
  });

  it('is due from the age asked for', () => {
    expect(noteIsDue(held(7 * day), context)).toBe(true);
    expect(noteIsDue(held(5 * day), { ...context, renewAfterMs: 5 * day })).toBe(true);
  });
});
