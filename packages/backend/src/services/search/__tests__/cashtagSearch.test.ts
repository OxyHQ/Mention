import { describe, expect, it } from 'bun:test';
import { sql as raw } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { cashtagSymbol } from '@mention/shared-types';
import { cashtagAliasRegex, postSearchText } from '../cashtagSearch';

const fair = cashtagSymbol('FAIR');

/** The alias regex as JS reads it: Postgres' `[:alnum:]` is a letter or a digit, `~*` ignores case. */
function aliasMatches(body: string): boolean {
  const source = fair && cashtagAliasRegex(fair);
  if (!source) return false;
  return new RegExp(source.replaceAll('[:alnum:]', '\\p{L}\\p{N}'), 'iu').test(body);
}

describe('postSearchText', () => {
  it('searches a cashtag by any of its aliases: the words to find, rechecked by facet or written alias', () => {
    for (const typed of ['$FAIR', '$fair', '⊜FAIR', '#FAIR', '#FairCoin', 'FairCoin', 'faircoin']) {
      const text = postSearchText(typed);
      expect(text.query).toBe('fair or faircoin');
      const { sql, params } = new PgDialect({ casing: 'snake_case' }).sqlToQuery(
        text.match ?? raw`false`,
      );
      expect(sql).toContain('"body_facets" @> $1::jsonb');
      expect(sql).toContain('"body" ~* $2');
      expect(params[0]).toBe('[{"type":"cashtag","tag":"FAIR"}]');
    }
  });

  it('leaves any other query as typed, with no recheck', () => {
    expect(postSearchText('FAIR')).toEqual({ query: 'FAIR' });
    expect(postSearchText('$FAIR price')).toEqual({ query: '$FAIR price' });
    expect(postSearchText('$AAPL')).toEqual({ query: '$AAPL' });
  });
});

describe('the written aliases', () => {
  it('reads #FAIR, #FairCoin and FairCoin as words of their own, in any case', () => {
    for (const body of ['#FAIR now', 'big #faircoin day', 'FairCoin wallet', 'paid in FAIRCOIN.']) {
      expect(aliasMatches(body)).toBe(true);
    }
  });

  it('never the bare word fair, nor an alias inside a longer word', () => {
    for (const body of [
      "that's not fair",
      'a fair price',
      'Fair enough',
      'FairCoins',
      'unfaircoin',
      '#FAIRly',
    ]) {
      expect(aliasMatches(body)).toBe(false);
    }
  });

  it('leaves $FAIR and ⊜FAIR to the stored cashtag facet', () => {
    expect(fair && cashtagAliasRegex(fair)).not.toContain('$fair');
    expect(fair && cashtagAliasRegex(fair)).not.toContain('⊜');
  });
});
