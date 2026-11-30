/** What the stored evidence says: precedence, freshness and account weights. */

import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import { judgeBatch } from '../services/quality/batch';
import {
  accountWeight,
  juryStandingOf,
  NO_RULINGS,
  overrulingOf,
  storedRuleReason,
  type StoredVerdict,
} from '../services/quality/standing';

const { revision } = MtnConfig.feed.recommendationQuality;
const { visionRevision, storedVerdictMaxAgeMs, accountNote, accountJury } =
  MtnConfig.feed.qualitySignals;
const now = Date.now();

const row = (over: Partial<StoredVerdict> = {}): StoredVerdict => ({
  judge: 'rules',
  verdict: 'junk',
  reason: 'image_farm',
  revision,
  judgedAt: new Date(now),
  ...over,
});
const vision = (verdict: 'junk' | 'keep') =>
  row({ judge: 'vision', verdict, reason: null, revision: visionRevision });

const ruled = juryStandingOf([{ postId: 'p', subjectOxyUserId: 'a' }]);

describe('what overrules the rules', () => {
  it('puts a jury over a model, and a model over silence', () => {
    expect(overrulingOf('p', [vision('keep')], ruled, now)).toBe('jury');
    expect(overrulingOf('p', [vision('keep')], NO_RULINGS, now)).toBe('cleared');
    expect(overrulingOf('p', [vision('junk')], NO_RULINGS, now)).toBe('vision');
    expect(overrulingOf('p', [row()], NO_RULINGS, now)).toBeUndefined();
  });

  it('ignores a model verdict of another revision, or too old', () => {
    const old = new Date(now - storedVerdictMaxAgeMs);
    for (const stale of [
      { ...vision('junk'), revision: visionRevision + 1 },
      { ...vision('junk'), judgedAt: old },
    ]) {
      expect(overrulingOf('p', [stale], NO_RULINGS, now)).toBeUndefined();
    }
  });

  it('answers a stored rule only while it is fresh and of the current rules', () => {
    expect(storedRuleReason([row()], now)).toBe('image_farm');
    expect(storedRuleReason([row({ revision: revision + 1 })], now)).toBeUndefined();
    expect(
      storedRuleReason([row({ judgedAt: new Date(now - storedVerdictMaxAgeMs) })], now),
    ).toBeUndefined();
    expect(storedRuleReason([vision('junk')], now)).toBeUndefined();
  });
});

describe('an account’s weight', () => {
  const note = (junk: number, sample = 20, shortCaptionImages = 0) => ({
    junk,
    sample,
    shortCaptionImages,
  });
  const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;

  it('is full without a note or a ruling, and for a mostly good record', () => {
    expect(accountWeight(undefined, undefined)).toBe(1);
    expect(accountWeight(note(10), undefined)).toBe(1);
  });

  it('falls with the share of junk, never to nothing', () => {
    const some = accountWeight(note(15), undefined);
    const all = accountWeight(note(20), undefined);
    expect(some).toBeLessThan(1);
    expect(all).toBeLessThan(some);
    expect(all).toBeCloseTo(accountNote.weightAtAllJunk);
  });

  it('says nothing about an account with too few posts to read', () => {
    expect(accountWeight(note(minSample - 1, minSample - 1), undefined)).toBe(1);
  });

  it('never counts an account’s pictures against its other posts', () => {
    // An image farm by the rules: every picture is junk, every written post is not.
    expect(accountWeight(note(15, 20, 15), undefined)).toBe(1);
    // Nine in ten wordless pictures and too few other posts to say anything.
    expect(accountWeight(note(20, 20, 20 - minSample + 1), undefined)).toBe(1);
    // Not a farm: pictures captioned with tags alone, rejected for the tags.
    expect(accountWeight(note(8, 20, 8), undefined)).toBe(1);
  });

  it('weighs a farm by the junk among its other posts, however many pictures', () => {
    // Eight other posts, all junk, beside twelve pictures or beside forty.
    const few = accountWeight(note(20, 20, 12), undefined);
    expect(few).toBeCloseTo(accountNote.weightAtAllJunk);
    expect(accountWeight(note(48, 48, 40), undefined)).toBeCloseTo(few);
  });

  it('weighs an account a jury ruled against whole, or on several posts', () => {
    const rulings = juryStandingOf([
      { postId: 'p1', subjectOxyUserId: 'once' },
      { postId: 'p2', subjectOxyUserId: 'twice' },
      { postId: 'p3', subjectOxyUserId: 'twice' },
      // Two cases about one post are one post.
      { postId: 'p4', subjectOxyUserId: 'same' },
      { postId: 'p4', subjectOxyUserId: 'same' },
      { postId: null, subjectOxyUserId: 'whole' },
    ]).accounts;
    expect(accountWeight(undefined, rulings.get('once'))).toBe(1);
    expect(accountWeight(undefined, rulings.get('same'))).toBe(1);
    expect(accountWeight(undefined, rulings.get('twice'))).toBe(accountJury.weight);
    expect(accountWeight(undefined, rulings.get('whole'))).toBe(accountJury.weight);
  });
});

describe('a stored history in an import read', () => {
  const picture = {
    authorKey: 'actor',
    isReply: false,
    post: { body: '', hasImage: true },
  };
  const farm = new Map([['actor', { sample: 10, shortCaptionImages: 10 }]]);

  it('answers a read too small to show one', () => {
    expect(judgeBatch([picture])[0]?.verdict).toBe('keep');
    expect(judgeBatch([picture], farm)[0]?.reasons).toEqual(['image_farm']);
  });

  it('gives way to a read that shows its own', () => {
    const written = {
      authorKey: 'actor',
      isReply: false,
      post: { body: 'a whole sentence about something that happened to me today' },
    };
    const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
    const read = [picture, ...Array.from({ length: minSample }, () => written)];
    expect(judgeBatch(read, farm)[0]?.verdict).toBe('keep');
  });
});
