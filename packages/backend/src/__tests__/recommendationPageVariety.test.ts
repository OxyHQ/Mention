/**
 * Variety on a page of strangers. Every text here is synthetic.
 */

import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import { selectVaried, type VarietyUnit } from '../mtn/feed/recommendation/pageVariety';

const { maxPerStory, minPerTopic } = MtnConfig.feed.recommendationQuality.pageVariety;
const maxPerAuthor = MtnConfig.ranking.diversity.maxPerAuthorPerPage;

interface Item extends Partial<Omit<VarietyUnit, 'authors'>> {
  id: string;
  author?: string;
  posts?: number;
}

const unitOf = (item: Item): VarietyUnit => ({
  authors: new Map([[item.author ?? `author-${item.id}`, item.posts ?? 1]]),
  text: item.text ?? '',
  story: item.story,
  source: item.source,
  topic: item.topic,
  exempt: item.exempt ?? false,
});

const ids = (items: Item[]) => items.map((item) => item.id);
const choose = (items: Item[], limit = 10) => selectVaried(items, unitOf, limit);

const LONG =
  'the library opens a new reading room on the second floor with tables lamps and quiet corners for everyone';

it('keeps the original selection and skips duplicates when preparing one replacement', () => {
  const posts = [
    { id: 'first', text: LONG },
    { id: 'second' },
    { id: 'copy', text: LONG },
    { id: 'spare' },
  ];
  const normal = selectVaried(posts, unitOf, 2, true);
  const { reserve, ...primary } = selectVaried(posts, unitOf, 2, true, true);
  expect(primary).toEqual(normal);
  expect(reserve?.id).toBe('spare');
  expect(selectVaried(posts.slice(0, 3), unitOf, 2, true, true).reserve).toBeUndefined();
});

describe('near-identical text', () => {
  it('appears once per page across different authors', () => {
    const result = choose([
      { id: '1', text: LONG },
      { id: '2', text: `${LONG} #library https://example.com/x` },
      { id: '3', text: `Look: ${LONG}` },
      { id: '4', text: 'a completely different note about gardening tomatoes in a small yard' },
    ]);
    expect(ids(result.page)).toEqual(['1', '4']);
    expect(ids(result.duplicates)).toEqual(['2', '3']);
  });

  it('is not collapsed within one author, whose posts the author cap bounds', () => {
    const result = choose([
      { id: '1', author: 'a', text: LONG },
      { id: '2', author: 'a', text: LONG },
    ]);
    expect(ids(result.page)).toEqual(['1', '2']);
  });

  it('leaves short and empty texts alone', () => {
    const result = choose([
      { id: '1', text: 'good morning' },
      { id: '2', text: 'good morning' },
      { id: '3', text: '' },
      { id: '4', text: '' },
    ]);
    expect(ids(result.page)).toEqual(['1', '2', '3', '4']);
  });

  it('never fills a short page with a copy', () => {
    const result = choose([
      { id: '1', text: LONG },
      { id: '2', text: LONG },
    ]);
    expect(ids(result.page)).toEqual(['1']);
  });
});

describe('page caps', () => {
  const many = (count: number, item: (index: number) => Omit<Item, 'id'>, prefix = 'x') =>
    Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, ...item(index) }));

  it('holds one author to the cap while others can fill the page', () => {
    const prolific = many(8, () => ({ author: 'a' }), 'a');
    const others = many(8, () => ({}), 'o');
    const result = choose([...prolific, ...others], 8);
    expect(result.page.filter((item) => item.author === 'a')).toHaveLength(maxPerAuthor);
    expect(result.page).toHaveLength(8);
    expect(result.deferred).toHaveLength(8 - maxPerAuthor);
  });

  it('counts every post of a thread against its author, but always fits the first', () => {
    const result = choose(
      [
        { id: 'thread', author: 'a', posts: maxPerAuthor + 1 },
        { id: 'again', author: 'a' },
        { id: 'other' },
      ],
      2,
    );
    expect(ids(result.page)).toEqual(['thread', 'other']);
  });

  it('relaxes a network cap before overflowing one author on a localized page', () => {
    const local = many(8, () => ({ author: 'one', source: 'native' }), 'local');
    const remote = many(20, () => ({ source: 'federated' }), 'remote');
    const result = choose([...local, ...remote], 20);
    expect(result.page).toHaveLength(20);
    expect(result.page.filter((item) => item.author === 'one')).toHaveLength(maxPerAuthor);
    expect(result.deferred).toHaveLength(8);
  });

  it('checks held copies against earlier refills and counts their authors', () => {
    const remote = many(6, () => ({ source: 'federated' }), 'remote');
    const result = choose([
      ...remote,
      { id: 'first', source: 'federated', text: LONG },
      { id: 'copy', source: 'federated', text: LONG },
      ...many(4, () => ({ source: 'federated', author: 'same' }), 'more'),
      { id: 'other', source: 'federated' },
    ]);
    expect(ids(result.duplicates)).toEqual(['copy']);
    expect(result.page).toHaveLength(10);
    expect(ids(result.page)).toContain('first');
  });

  it('lets deferred posts fill an otherwise short page', () => {
    const result = choose(
      many(5, () => ({ author: 'a' })),
      5,
    );
    expect(result.page).toHaveLength(5);
    expect(result.deferred).toHaveLength(0);
  });

  it('bounds one story and one topic', () => {
    const story = many(6, () => ({ story: 's' }), 's');
    const topic = many(6, () => ({ topic: 'sports' }), 't');
    const others = many(10, () => ({}), 'o');
    const result = choose([...story, ...topic, ...others], 12);
    expect(result.page.filter((item) => item.story === 's')).toHaveLength(maxPerStory);
    expect(result.page.filter((item) => item.topic === 'sports')).toHaveLength(minPerTopic);
    expect(result.page).toHaveLength(12);
  });

  it('prefers another author on a public page and retains repeats when supply is scarce', () => {
    const burst = many(4, () => ({ author: 'one' }), 'b');
    const others = many(4, () => ({}), 'o');
    expect(ids(selectVaried([...burst, ...others], unitOf, 6, true).page)).toEqual([
      'b0',
      'b1',
      'o0',
      'o1',
      'o2',
      'o3',
    ]);
    expect(selectVaried(burst, unitOf, 4, true).page).toHaveLength(4);
  });

  it('samples other subjects and stories on public pages without starving a narrow feed', () => {
    const story = many(6, () => ({ story: 's' }), 's');
    const topic = many(6, () => ({ topic: 'sports' }), 't');
    const pool = [...story, ...topic, ...many(20, () => ({}), 'o')];
    const { page } = selectVaried(pool, unitOf, 20, true);
    expect(page.filter((item) => item.story === 's')).toHaveLength(2);
    expect(page.filter((item) => item.topic === 'sports')).toHaveLength(3);
    expect(page).toHaveLength(20);
    expect(selectVaried(story, unitOf, 6, true).page).toHaveLength(6);
    expect(choose(pool, 20).page.filter((item) => item.story === 's')).toHaveLength(maxPerStory);
  });

  it('counts a chosen author but never holds them back', () => {
    const result = choose(
      [
        ...many(5, () => ({ author: 'followed', exempt: true, story: 's' }), 'f'),
        { id: 'stranger', story: 's' },
        { id: 'free' },
      ],
      6,
    );
    expect(ids(result.page)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'free']);
  });
});

it('makes room for other networks without starving a single-source page', () => {
  const imports = Array.from({ length: 20 }, (_, i) => ({ id: String(i), source: 'bluesky' }));
  const locals = Array.from({ length: 4 }, (_, i) => ({ id: 'local' + i, source: 'native' }));
  expect(choose(imports).page).toHaveLength(10);
  const selection = choose([...imports, ...locals]);
  expect(selection.page.filter((p) => p.source === 'native')).toHaveLength(4);
  expect(selection.deferred).toHaveLength(14);
  expect(selection.duplicates).toHaveLength(0);
});
