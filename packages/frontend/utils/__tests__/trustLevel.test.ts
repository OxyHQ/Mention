import { asTrustLevel, trustLevelOf } from '../trustLevel';

describe('asTrustLevel', () => {
  it('keeps an integer level 0..4 and drops anything else without clamping', () => {
    expect([0, 1, 4].map(asTrustLevel)).toEqual([0, 1, 4]);
    for (const junk of [5, -1, 2.5, '3', null, undefined, Number.NaN]) {
      expect(asTrustLevel(junk)).toBeUndefined();
    }
  });
});

describe('trustLevelOf', () => {
  it('reads the level off a user and tolerates a missing user', () => {
    expect(trustLevelOf({ trustLevel: 3 })).toBe(3);
    expect(trustLevelOf({})).toBeUndefined();
    expect(trustLevelOf(null)).toBeUndefined();
  });
});
