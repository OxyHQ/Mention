import type { CandidatePost } from '../mtn/feed/engine/types';
import { expect, it } from 'bun:test';
import {
  spaceSocialPage,
  mixWindow,
  mixKey,
  originOf,
  type MixKey,
} from '../mtn/feed/recommendation/windowMix';

const mix = (items: MixKey[], previous: MixKey[] = []) =>
  mixWindow(items, (k) => k, items.length, previous);

it('interrupts a run across the page boundary without losing the high-ranked alternative', () => {
  const first = { author: 'same', topic: 'politics' };
  const second = { author: 'b', topic: 'politics' };
  const science = { author: 'c', topic: 'science' };
  expect(mix([first, second, science], [first])).toEqual([science, first, second]);
  expect(mix([first, second, science])).toEqual([first, science, second]);
});
it('rotates networks and replies only where there is an alternative', () => {
  const imports: MixKey[] = Array.from({ length: 6 }, (_, i) => ({
    source: 'bluesky',
    author: String(i),
  }));
  const native: MixKey = { source: 'native' };
  expect(mix([...imports, native])[3]).toBe(native);
  expect(mix(imports)).toEqual(imports);
  const root = { author: 'c' };
  const replies = [
    { author: 'a', reply: true },
    { author: 'b', reply: true },
  ];
  expect(mix([...replies, root])).toEqual([replies[0], root, replies[1]]);
});
it('spaces a burst, preserves order within a single account and keeps the full inventory', () => {
  const burst = Array.from({ length: 14 }, (_, index) => ({ author: 'a', index }));
  const other = { author: 'b', index: 14 };
  const result = mixWindow([...burst, other], (v) => v, 10);
  expect(result[1]).toBe(other);
  expect(result.filter((v) => v !== other)).toEqual(burst);
  expect(mixWindow([...burst, other], (v) => v, 10, [], 3)[3]).toBe(other);
});
it('derives only coarse network provenance from public transport data', () => {
  expect(originOf({})).toBe('native');
  expect(originOf({ federation: { activityId: 'at://did:plc:a/app.bsky.feed.post/id' } })).toBe(
    'bluesky',
  );
  expect(originOf({ federation: { url: 'https://x.com/person/status/1' } })).toBe('x');
  expect(originOf({ federation: { url: 'https://notx.com/x.com/status/1' } })).toBe('federated');
});

it('spreads scarce alternatives through a dominated social page', () => {
  const rows = Array.from({ length: 16 }, (_, i) => ({ author: 'same', i }));
  const other = { author: 'different', i: 16 };
  const page = spaceSocialPage([...rows, other], (v) => v.author);
  expect(page[8]).toBe(other);
  expect(page.filter((v) => v !== other)).toEqual(rows);
});

it('breaks a repeated topic across pages even when the last four items look varied', () => {
  const previous = [
    'science',
    'art',
    'science',
    'music',
    'sports',
    'science',
    'books',
    'culture',
  ].map((topic) => ({ topic }));
  const next = [{ topic: 'science' }, { topic: 'technology' }];
  expect(mix(next, previous)).toEqual([next[1], next[0]]);
});

it('spaces coverage of the same event across accounts and page boundaries without storing text', () => {
  const key = (author: string, text: string) =>
    mixKey({ oxyUserId: author, _recommendationText: text } as CandidatePost, false);
  const a = key('one', 'Hoy en Puerto Blanco se anuncia el nuevo parque');
  const b = key('two', 'Se inaugura el parque de Puerto Blanco');
  const c = key('three', 'Noticias desde Monte Verde');
  expect(a.story).toBeTruthy();
  expect(a.story).toEqual(b.story);
  expect(JSON.stringify(a).toLowerCase()).not.toContain('puerto');
  expect(mix([a, b, c])).toEqual([a, c, b]);
  expect(mix([b, c], [a])).toEqual([c, b]);
  expect(mix([a, b])).toEqual([a, b]);
});

it('gives other voices a turn after two appearances even across pages', () => {
  const post = (author: string): MixKey => ({ author, source: 'federated' });
  const recent = ['a', 'b', 'a', 'b'].map(post);
  const items = ['a', 'b', 'c', 'd'].map(post);
  const result = mix(items, recent);
  expect(result.slice(0, 2)).toEqual(items.slice(2));
  expect(result.slice(2)).toEqual(items.slice(0, 2));
  expect(mix(items.slice(0, 2), recent)).toEqual(items.slice(0, 2));
});

it('rotates interleaved sources and topics beyond eight positions while keeping every post', () => {
  const post = (author: string, topic?: string): MixKey => ({ author, topic, source: 'bluesky' });
  const recent = [
    post('a', 'politics'),
    post('b'),
    post('c', 'politics'),
    post('d'),
    post('e'),
    post('a'),
    post('f', 'politics'),
    post('d'),
    post('b'),
  ];
  const next = [post('a'), post('c', 'politics'), post('d'), post('g'), post('h', 'science')];
  const ordered = mix(next, recent);
  expect(ordered.slice(0, 2)).toEqual(next.slice(3));
  expect(ordered).toHaveLength(next.length);
  expect(new Set(ordered)).toEqual(new Set(next));
});
