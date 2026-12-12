import { describe, expect, it } from 'bun:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { MtnConfig } from '@mention/shared-types';
import { TrendingType, TRENDING_TYPES } from '../../../db/schema/discovery';
import { extractTrendTerms } from '../termExtraction';
import { trendCandidateUnionSql } from '../termSpace';
import { requiredAuthorsForTerm } from '../trendDetection';
import { cashtagTrendLabel, resolveTrendType } from '../trendItems';

// A registry cashtag trends as ONE term, `$fair`, under every spelling of it, through the same
// pipeline as a hashtag; `#FairCoin` and the word `FairCoin` no longer score on their own.

describe('cashtag trend terms', () => {
  it('counts every alias as $fair, once per post', () => {
    for (const text of [
      'Buying $FAIR today',
      'Paid in ⊜FAIR',
      'Love #FairCoin',
      'What is FairCoin worth',
      'All of them: $fair ⊜FAIR #FAIR #faircoin FairCoin',
    ]) {
      const terms = extractTrendTerms({ text });
      expect(terms.filter((term) => term === '$fair')).toEqual(['$fair']);
      expect(terms).not.toContain('faircoin');
      expect(terms).not.toContain('fair');
    }
  });

  it('maps an alias hashtag the composer sent to $fair, never to a hashtag term', () => {
    const terms = extractTrendTerms({
      text: 'a quiet post',
      hashtags: ['faircoin', 'fair', 'bloom'],
    });
    expect(terms).toContain('$fair');
    expect(terms).toContain('bloom');
    expect(terms).not.toContain('faircoin');
    expect(terms).not.toContain('fair');
  });

  it('keeps the words around an alias apart, and an alias inside a link out', () => {
    const terms = extractTrendTerms({ text: 'Big Tokyo FairCoin Meetup' });
    expect(terms).toContain('$fair');
    expect(terms).not.toContain('tokyo meetup');
    expect(extractTrendTerms({ text: 'see https://example.com/tags#faircoin now' })).not.toContain(
      '$fair',
    );
  });

  it('opens nothing on a word that is no alias: the bare word fair is never the cashtag', () => {
    expect(extractTrendTerms({ text: "That's not fair" })).not.toContain('$fair');
    expect(extractTrendTerms({ text: 'That was not fair at all' })).not.toContain('$fair');
    expect(
      extractTrendTerms({ text: 'Off to the County Fair with Fair Trade coffee' }),
    ).not.toContain('$fair');
    expect(extractTrendTerms({ text: 'FairCoins and US$FAIR' })).not.toContain('$fair');
  });
});

describe('cashtag trend rows', () => {
  it('is a type of its own, in the CHECK and the public enum', () => {
    expect(TRENDING_TYPES).toContain('cashtag');
    expect(TrendingType.CASHTAG).toBe('cashtag');
  });

  it('files a $-term as a cashtag, however its posts wrote it', () => {
    const base = { hasTopic: false, topicVolume: 0, hashtagVolume: 0, volume: 10 };
    expect(resolveTrendType({ ...base, term: '$fair' })).toBe(TrendingType.CASHTAG);
    expect(resolveTrendType({ ...base, term: '$fair', hasTopic: true })).toBe(TrendingType.CASHTAG);
    expect(resolveTrendType({ ...base, term: 'fair' })).toBe(TrendingType.ENTITY);
    expect(resolveTrendType({ ...base, term: 'fair', hashtagVolume: 10 })).toBe(
      TrendingType.HASHTAG,
    );
  });

  it('names a cashtag row by its symbol, never from its posts', () => {
    expect(cashtagTrendLabel('$fair')).toEqual({ displayName: '$FAIR', category: 'other' });
    expect(cashtagTrendLabel('faircoin')).toBeUndefined();
  });

  it("takes a hashtag's author floor, not a bare word's", () => {
    expect(requiredAuthorsForTerm({ term: '$fair', hashtagVolume: 0 })).toBe(
      MtnConfig.trending.detection.minAuthors,
    );
    expect(requiredAuthorsForTerm({ term: 'fair', hashtagVolume: 0 })).toBe(
      MtnConfig.trending.detection.minBareEntityAuthors,
    );
  });

  it("drops the alias hashtags from a post's candidate terms", () => {
    const { sql, params } = new PgDialect().sqlToQuery(trendCandidateUnionSql());
    expect(sql).toContain('array_remove(array_remove(coalesce("posts"."hashtags"');
    expect(params).toEqual(['fair', 'faircoin']);
  });
});
