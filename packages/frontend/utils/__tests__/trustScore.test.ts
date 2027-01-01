import { asTrustScore, trustScoreOf } from '../trustScore';

describe('asTrustScore', () => {
  it('keeps an integer percentage 0..100 and drops anything else without clamping', () => {
    expect([0, 1, 100].map(asTrustScore)).toEqual([0, 1, 100]);
    for (const junk of [101, -1, 2.5, '30', null, undefined, Number.NaN]) {
      expect(asTrustScore(junk)).toBeUndefined();
    }
  });
});

describe('trustScoreOf', () => {
  it('reads the score off a user and tolerates a missing user', () => {
    expect(trustScoreOf({ trustScore: 30 })).toBe(30);
    expect(trustScoreOf({})).toBeUndefined();
    expect(trustScoreOf(null)).toBeUndefined();
  });
});
