import { describe, expect, it } from 'bun:test';
import { compileTopicMatcher, normalizeForMatch } from '../topicMatcher';
import { exampleTopic } from '../../../__tests__/helpers/topicContextFixtures';

const matches = (input: Parameters<ReturnType<typeof compileTopicMatcher>>[0], overrides = {}) =>
  compileTopicMatcher(exampleTopic(overrides))(input);

describe('topic matching', () => {
  it('matches a term case-insensitively', () => {
    expect(matches({ surface: 'search', query: 'About EXAMPLE-TERM today' })).toBe(true);
  });

  it('ignores diacritics on either side', () => {
    expect(matches({ surface: 'search', query: 'termino-ejemplo' })).toBe(true);
    expect(matches({ surface: 'search', query: 'TÉRMINO-EJEMPLO' })).toBe(true);
    expect(matches({ surface: 'search', query: 'beispiel-begriff' })).toBe(true);
    expect(
      matches({ surface: 'search', query: 'cafe' }, { match: { terms: { fr: ['café'] } } }),
    ).toBe(true);
  });

  it('matches terms from every language, whatever language the reader uses', () => {
    expect(matches({ surface: 'search', query: 'beispiel-begriff' })).toBe(true);
    expect(matches({ surface: 'search', query: 'example phrase' })).toBe(true);
  });

  it('treats whitespace inside a phrase loosely', () => {
    expect(matches({ surface: 'search', query: 'an   example\tphrase here' })).toBe(true);
  });

  it('matches whole terms only', () => {
    expect(matches({ surface: 'search', query: 'counter-example-terms' })).toBe(false);
    expect(matches({ surface: 'search', query: 'example-terms' })).toBe(false);
    expect(matches({ surface: 'search', query: 'myexample-term' })).toBe(false);
    expect(matches({ surface: 'search', query: 'example-term!' })).toBe(true);
    expect(matches({ surface: 'search', query: '(example-term)' })).toBe(true);
  });

  it('matches a hashtag with or without #, in any case', () => {
    expect(matches({ surface: 'hashtag', hashtag: 'exampletag' })).toBe(true);
    expect(matches({ surface: 'hashtag', hashtag: '#EXAMPLETAG' })).toBe(true);
    expect(matches({ surface: 'hashtag', hashtag: 'exampletags' })).toBe(false);
    expect(matches({ surface: 'hashtag', hashtag: 'other' })).toBe(false);
  });

  it('finds a configured hashtag written inside a search', () => {
    expect(matches({ surface: 'search', query: 'news #ExampleTag' })).toBe(true);
    expect(matches({ surface: 'search', query: 'news #ExampleTagging' })).toBe(false);
  });

  it('only applies on the configured surfaces', () => {
    const overrides = { match: { terms: { en: ['example-term'] }, surfaces: ['search'] } };
    expect(matches({ surface: 'search', query: 'example-term' }, overrides)).toBe(true);
    expect(matches({ surface: 'trend', query: 'example-term' }, overrides)).toBe(false);
  });

  it('matches nothing when no rules are configured', () => {
    expect(
      matches({ surface: 'search', query: 'anything' }, { match: { terms: {}, hashtags: [] } }),
    ).toBe(false);
  });

  it('matches nothing without a query or hashtag', () => {
    expect(matches({ surface: 'search' })).toBe(false);
  });

  it('escapes regular-expression characters in a term', () => {
    const overrides = { match: { terms: { en: ['a.b (c)'] } } };
    expect(matches({ surface: 'search', query: 'a.b (c)' }, overrides)).toBe(true);
    expect(matches({ surface: 'search', query: 'axb (c)' }, overrides)).toBe(false);
  });
});

describe('normalizeForMatch', () => {
  it('lower-cases, strips marks and collapses whitespace', () => {
    expect(normalizeForMatch('  ÁRBOL \n Ñandú ')).toBe('arbol nandu');
  });
});
