import { topicName } from '../services/topics/topicNames';
import {
  suggestionsFromCatalogue,
  refreshTopicRelations,
  refreshLocalizedRelations,
  topicRelations,
  topicSuggestions,
} from '../services/topics/topicSuggestions';
import { describe, expect, it } from 'bun:test';
import {
  buildRelations,
  DEFAULT_RELATEDNESS_PRIOR,
  pairScore,
  pairsFromItem,
  posteriorConditional,
} from '../services/topics/relatedness';

const volumes = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe('topic relatedness scoring', () => {
  it('starts at the prior mean and rises with evidence, never past 1', () => {
    const { alpha, beta } = DEFAULT_RELATEDNESS_PRIOR;
    expect(posteriorConditional(0, 0)).toBeCloseTo(alpha / (alpha + beta));
    expect(posteriorConditional(2, 2)).toBeLessThan(posteriorConditional(200, 200));
    expect(posteriorConditional(1_000_000, 1_000_000)).toBeLessThanOrEqual(1);
  });

  it('scores a pair symmetrically by its weaker direction', () => {
    expect(pairScore(10, 10, 1000)).toBe(pairScore(10, 1000, 10));
    expect(pairScore(10, 10, 1000)).toBe(posteriorConditional(10, 1000));
  });
});

describe('buildRelations', () => {
  it('relates both topics of a qualifying edge and drops thin ones', () => {
    const relations = buildRelations(
      [
        { a: 'a', b: 'b', count: 5 },
        { a: 'a', b: 'c', count: 2 },
      ],
      volumes({ a: 10, b: 10, c: 10 }),
      { minCooccurrence: 3 },
    );
    expect(relations.get('a')?.map((r) => r.topic)).toEqual(['b']);
    expect(relations.get('b')?.map((r) => r.topic)).toEqual(['a']);
    expect(relations.has('c')).toBe(false);
  });

  it('keeps the top K strongest first, ties by topic id regardless of input order', () => {
    const counts = volumes({ hub: 100, a: 50, b: 50, c: 50 });
    const edges = [
      { a: 'hub', b: 'c', count: 9 },
      { a: 'hub', b: 'b', count: 5 },
      { a: 'hub', b: 'a', count: 5 },
    ];
    const forward = buildRelations(edges, counts, { topK: 2 }).get('hub');
    const reversed = buildRelations([...edges].reverse(), counts, { topK: 2 }).get('hub');
    expect(forward?.map((r) => r.topic)).toEqual(['c', 'a']);
    expect(reversed).toEqual(forward);
  });

  it('rejects input that breaks the counting invariants', () => {
    const counts = volumes({ a: 5, b: 8 });
    expect(() => buildRelations([{ a: 'a', b: 'a', count: 3 }], counts)).toThrow('itself');
    expect(() => buildRelations([{ a: 'a', b: 'b', count: 6 }], counts)).toThrow('smaller volume');
    expect(() => buildRelations([{ a: 'a', b: 'z', count: 3 }], counts)).toThrow('no volume');
    expect(() =>
      buildRelations(
        [
          { a: 'a', b: 'b', count: 3 },
          { a: 'b', b: 'a', count: 3 },
        ],
        counts,
      ),
    ).toThrow('duplicate edge');
    expect(() => buildRelations([], counts, { topK: 0 })).toThrow('topK');
  });
});

describe('pairsFromItem', () => {
  it('yields canonical unordered pairs, deduplicated and capped to the heaviest topics', () => {
    expect(
      pairsFromItem([
        { topic: 'c', weight: 1 },
        { topic: 'a', weight: 1 },
        { topic: 'a', weight: 3 },
        { topic: 'b', weight: 2 },
      ]),
    ).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'c'],
    ]);
    const many = Array.from({ length: 20 }, (_, i) => ({ topic: `t${i}`, weight: i + 1 }));
    const pairs = pairsFromItem(many, 8);
    expect(pairs).toHaveLength(28);
    expect(new Set(pairs.flat()).has('t0')).toBe(false);
  });

  it('rejects non-positive weights and a cap below two', () => {
    expect(() => pairsFromItem([{ topic: 'a', weight: 0 }])).toThrow('positive finite');
    expect(() => pairsFromItem([], 1)).toThrow('at least 2');
  });
});

it('learns useful neighbors from independent authors and keeps child chips local and specific', () => {
  const evidence = (author: string, topic: string) => ({
    author,
    tags: new Set(['science', topic]),
  });
  const relations = topicRelations([
    ...Array.from({ length: 20 }, () => evidence('one', 'music')),
    ...['a', 'b', 'c'].flatMap((author) => [
      evidence(author, 'tech'),
      evidence(author, 'politics'),
    ]),
  ]);
  expect(relations.get('science')?.map((r) => r.topic)).not.toContain('music');
  const chips = topicSuggestions(
    'science',
    [
      { topic: { slug: 'politics' }, score: 100 },
      { topic: { slug: 'biology', displayName: 'Biology' }, score: 5 },
    ],
    10,
    'es',
    relations.get('science'),
  );
  expect(chips[0].topic.displayName).toBe('Biología');
  expect(chips[2].topic.displayName).toBe('Física');
  expect(['Física', 'Física cuántica', 'Physics'].map(topicName)).toEqual([
    'physics',
    'physics',
    'physics',
  ]);
  expect(chips.map((item) => item.topic.slug)).toEqual(['biology', 'astronomy', 'physics', 'tech']);
});

it('can serve local children while the catalogue warms and propagates unknown topics', async () => {
  const pending = Promise.withResolvers<{ topic: { slug: string }; score: number }[]>();
  const early = await suggestionsFromCatalogue('science', pending.promise, 5, 'es', 1);
  expect(early.fallback).toBe(true);
  expect(early.related[0].topic.displayName).toBe('Astronomía');
  pending.resolve([{ topic: { slug: 'tech' }, score: 1 }]);
  const warm = await suggestionsFromCatalogue('science', pending.promise, 5, 'es');
  expect(warm.fallback).toBe(false);
  expect(warm.related.map((item) => item.topic.slug)).toContain('tech');
  await expect(
    suggestionsFromCatalogue('unlisted', Promise.reject(new Error('missing')), 5),
  ).rejects.toThrow('missing');
});

it('combines multilingual aliases without crossing audiences or learning from a single author', () => {
  const vote = (author: string, ...names: string[]) => ({ author, tags: new Set(names) });
  refreshTopicRelations(
    [
      vote('one', '#Astronomía', 'machine_learning'),
      vote('two', 'astronomy', 'AI'),
      vote('three', 'ASTRONOMÍA', 'artificial intelligence'),
      vote('one', 'astronomy', 'jazz'),
      vote('one', 'astronomía', 'jazz'),
      vote('one', 'astronomía', 'jazz'),
    ],
    'es',
  );
  try {
    const chips = topicSuggestions(
      'Ciencia',
      [
        { topic: { slug: 'Política' }, score: 10 },
        { topic: { slug: 'foreign_policy' }, score: 8 },
        { topic: { slug: 'Astronomía' }, score: 2 },
        { topic: { slug: 'astronomy' }, score: 1 },
      ],
      10,
      'es-ES',
    );
    expect(chips.map((item) => item.topic.slug)).toEqual([
      'astronomy',
      'biology',
      'physics',
      'ai',
      'tech',
    ]);
    expect(chips[0].score).toBe(2);
    expect(topicSuggestions('science', [], 10, 'en').map((item) => item.topic.slug)).not.toContain(
      'ai',
    );
  } finally {
    refreshTopicRelations([], 'es');
  }
});

it('learns from multilingual reading windows without assigning translations to the reader language', () => {
  const votes = ['a', 'b', 'c'].map((author) => ({
    author,
    originals: ['pt'],
    tags: new Set(['science', 'jazz']),
  }));
  refreshLocalizedRelations(votes, ['pt', 'it']);
  const names = (locale: string) =>
    topicSuggestions('science', [], 10, locale).map((entry) => entry.topic.slug);
  try {
    expect(names('pt-BR')).toContain('jazz');
    expect(names('it')).not.toContain('jazz');
    refreshLocalizedRelations(
      votes.map((row) => ({ ...row, tags: new Set(['science', 'football']) })),
      ['pt'],
    );
    expect(names('pt')).toContain('football');
    expect(names('pt')).not.toContain('jazz');
  } finally {
    refreshTopicRelations([], 'mixed:pt');
    refreshTopicRelations([], 'pt');
  }
});
