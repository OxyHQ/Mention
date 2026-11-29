/**
 * Variety on a page of strangers. Every text here is synthetic.
 */

import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import { selectVaried, type VarietyUnit } from '../mtn/feed/recommendation/pageVariety';
import { countWithinAuthorCap } from '../mtn/feed/recommendation/policy';
import type { CandidatePost } from '../mtn/feed/engine/types';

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
  topic: item.topic,
  exempt: item.exempt ?? false,
});

const ids = (items: Item[]) => items.map((item) => item.id);
const choose = (items: Item[], limit = 10) => selectVaried(items, unitOf, limit);

const LONG =
  'the library opens a new reading room on the second floor with tables lamps and quiet corners for everyone';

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

describe('how much of a pool one page can hold', () => {
  it('counts each author only up to the cap', () => {
    const posts = Array.from({ length: 10 }, (_, index) => ({
      oxyUserId: index < 8 ? 'a' : `b${index}`,
    })) as unknown as CandidatePost[];
    expect(countWithinAuthorCap(posts)).toBe(maxPerAuthor + 2);
  });
});
