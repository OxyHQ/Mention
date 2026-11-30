/** An account's note and when it is worth writing. Every body is synthetic. */

import { describe, expect, it } from 'vitest';
import { assessAccount, noteNeedsWrite, type HeldNote } from '../services/quality/accountNote';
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

describe('noteNeedsWrite', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const day = 24 * 60 * 60 * 1000;
  const context = { revision: 1, now, rewriteAfterMs: day, renewAfterMs: 5 * day };
  const held = (ageMs: number, over: Partial<HeldNote> = {}): HeldNote => ({
    sample: 20,
    shortCaptionImages: 2,
    junk: 0,
    revision: 1,
    reviewedAt: new Date(now - ageMs),
    ...over,
  });
  const same = { sample: 20, shortCaptionImages: 2, junk: 0 };
  const moved = { sample: 21, shortCaptionImages: 3, junk: 0 };

  it('writes the first note, and one of other rules', () => {
    expect(noteNeedsWrite(undefined, same, context)).toBe(true);
    expect(noteNeedsWrite(held(0, { revision: 0 }), same, context)).toBe(true);
  });

  it('writes nothing for the same counts until the note is due', () => {
    expect(noteNeedsWrite(held(2 * day), same, context)).toBe(false);
    expect(noteNeedsWrite(held(5 * day), same, context)).toBe(true);
  });

  it('rewrites moved counts at most once a day', () => {
    expect(noteNeedsWrite(held(day / 2), moved, context)).toBe(false);
    expect(noteNeedsWrite(held(day), moved, context)).toBe(true);
  });

  it('writes at once when the account starts or stops being a farm', () => {
    expect(noteNeedsWrite(held(0), { sample: 20, shortCaptionImages: 18, junk: 18 }, context)).toBe(
      true,
    );
  });
});
