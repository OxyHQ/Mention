import { describe, expect, it } from 'bun:test';

import {
  CASHTAG_REGISTRY,
  cashtagForAlias,
  cashtagForHashtag,
  cashtagForTrendTerm,
  cashtagHashtagAliases,
  cashtagSearchQuery,
  cashtagSymbol,
  cashtagTrendTerm,
  findCashtagAliases,
  isCashtagTrendTerm,
} from '../src/cashtags';

const fair = cashtagSymbol('FAIR');

describe('cashtag registry', () => {
  it('knows FAIR as FairCoin, with its sign, icon, market and every alias', () => {
    expect(CASHTAG_REGISTRY[0]?.symbol).toBe('FAIR');
    expect(fair?.name).toBe('FairCoin');
    expect(fair?.sign).toBe('⊜');
    expect(fair?.market).toBe(true);
    expect(fair?.aliases).toEqual(['$FAIR', '⊜FAIR', '#FAIR', '#FairCoin', 'FairCoin']);
  });

  it('names a symbol in any case, with or without its $', () => {
    expect(cashtagSymbol('$fair')).toBe(fair);
    expect(cashtagSymbol(' FAIR ')).toBe(fair);
    expect(cashtagSymbol('$AAPL')).toBeUndefined();
    expect(cashtagSymbol('$')).toBeUndefined();
  });

  it('reads a query that is one alias, in any case, as its symbol; a bare ticker word is none', () => {
    for (const query of ['$FAIR', '⊜FAIR', '#fair', '#FairCoin', 'faircoin', ' FAIRCOIN ']) {
      expect(cashtagForAlias(query)).toBe(fair);
    }
    expect(cashtagForAlias('FAIR')).toBeUndefined();
    expect(cashtagForAlias('$FAIR price')).toBeUndefined();
  });
});

describe('findCashtagAliases', () => {
  it('finds every alias as a word of its own, case-insensitively, in reading order', () => {
    const text = 'FairCoin up, #faircoin and ⊜FAIR, $fair, #FAIR';
    expect(findCashtagAliases(text).map((m) => text.slice(m.start, m.end))).toEqual([
      'FairCoin',
      '#faircoin',
      '⊜FAIR',
      '$fair',
      '#FAIR',
    ]);
  });

  it('finds none inside a longer word or after a letter', () => {
    expect(findCashtagAliases('FairCoins US$FAIR unfaircoin #FAIRly fair play')).toEqual([]);
  });
});

describe('trend terms and search', () => {
  it('counts every alias as the cashtag term $fair', () => {
    expect(fair && cashtagTrendTerm(fair)).toBe('$fair');
    expect(isCashtagTrendTerm('$fair')).toBe(true);
    expect(isCashtagTrendTerm('fair')).toBe(false);
    expect(isCashtagTrendTerm('$')).toBe(false);
    expect(cashtagForTrendTerm('$fair')).toBe(fair);
    expect(cashtagForTrendTerm('faircoin')).toBeUndefined();
  });

  it('lists the hashtags that are aliases, canonical', () => {
    expect(cashtagHashtagAliases()).toEqual(['fair', 'faircoin']);
    expect(cashtagForHashtag('FairCoin')).toBe(fair);
    expect(cashtagForHashtag('#fair')).toBe(fair);
    expect(cashtagForHashtag('bitcoin')).toBeUndefined();
  });

  it('searches every alias in one query', () => {
    expect(fair && cashtagSearchQuery(fair)).toBe('fair or faircoin');
  });
});
