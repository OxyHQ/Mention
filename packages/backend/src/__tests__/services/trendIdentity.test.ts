import { trendLanguages } from '../../services/trending/trendRow';
import {
  selectForAudience,
  diverseTrends,
  type SerializedTrend,
} from '../../services/trending/trendRow';
import { describe, expect, it } from 'bun:test';
import { groupRowsByPresentedName } from '../../services/trending/trendIdentity';

describe('groupRowsByPresentedName — one name, one row', () => {
  it('groups rows labelled the same name, whatever their casing or punctuation', () => {
    const groups = groupRowsByPresentedName([
      { term: 'chinese', displayName: 'Jensen Huang', volume: 39 },
      { term: 'jensen huang', displayName: 'jensen-huang', volume: 18 },
      { term: 'ceo', displayName: 'Chinese spy', volume: 34 },
    ]);

    expect(groups).toEqual([['chinese', 'jensen huang']]);
  });

  it('leaves distinct names alone', () => {
    expect(
      groupRowsByPresentedName([
        { term: 'huang', displayName: 'Huang', volume: 10 },
        { term: 'jensen huang', displayName: 'Jensen Huang', volume: 18 },
      ]),
    ).toEqual([]);
  });
});

it('deduplicates localized subjects and makes room for another category before filling', () => {
  const row = (name: string, category = 'politics', conceptId?: string) =>
    ({ name, category, conceptId }) as SerializedTrend;
  const rows = [
    row('One', 'politics', 'a'),
    row('uno', 'politics', 'a'),
    row('ONE'),
    row('two'),
    row('three'),
    row('sky', 'science'),
  ];
  expect(diverseTrends(rows, 4).map((t) => t.name)).toEqual(['One', 'two', 'sky', 'three']);
});

it('prefers specific stories over unqualified adjectives and preserves names, hashtags and sparse results', () => {
  const row = (name: string, type = 'entity') => ({ name, type }) as SerializedTrend;
  const rows = [
    row('American'),
    row('American Airlines'),
    row('España'),
    row('French', 'hashtag'),
    row('AMERICAN'),
  ];
  expect(diverseTrends(rows, 3).map((t) => t.name)).toEqual([
    'American Airlines',
    'España',
    'French',
  ]);
  expect(diverseTrends(rows, 5).map((t) => t.name)).toEqual([
    'American Airlines',
    'España',
    'French',
    'American',
  ]);
  expect(diverseTrends([row('American'), row('American', 'hashtag')], 1)[0].type).toBe('hashtag');
});

it('respects preferred language before fallbacks, keeping regional and score order within each', () => {
  const row = (name: string, languages: string[], regions: string[] = []) =>
    ({ name, languages, regions }) as SerializedTrend;
  const rows = [
    row('fallback', ['en'], ['ES']),
    row('one', ['es']),
    row('two', ['es', 'en']),
    row('local', ['es'], ['ES']),
    row('other', ['nl']),
  ];
  const spanish = trendLanguages('es-MX,es-ES, en');
  expect(spanish).toEqual(['es', 'en']);
  expect(trendLanguages('nl,es,fr,de,en')).toEqual(['nl', 'es', 'fr', 'de']);
  expect(trendLanguages(undefined)).toEqual([]);
  expect(selectForAudience(rows, trendLanguages('en,es'))[0].name).toBe('fallback');
  expect(selectForAudience(rows, spanish, 'ES').map((t) => t.name)).toEqual([
    'local',
    'one',
    'two',
    'fallback',
  ]);
  expect(selectForAudience(rows, [])).toEqual(rows);
});
