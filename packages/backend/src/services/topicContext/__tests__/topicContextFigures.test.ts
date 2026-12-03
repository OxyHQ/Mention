import { describe, expect, it } from 'bun:test';
import { createTopicContext } from '../topicContext';
import {
  exampleLiveTopic,
  exampleSnapshot,
  snapshotsOf,
} from '../../../__tests__/helpers/topicContextFixtures';

const context = (snapshot: typeof exampleSnapshot | null) =>
  createTopicContext({
    topics: [exampleLiveTopic()],
    snapshots: snapshotsOf(snapshot),
  });

const search = { surface: 'search', query: 'example-term' } as const;

describe('live figures in a notice', () => {
  it('fills the body, the stat values and the headers from the one snapshot', async () => {
    const [topic] = await context(exampleSnapshot).match({ ...search, locale: 'en' });
    expect(topic?.body).toBe(
      'According to the Example API Org, 12,345 were counted (as of 4 Mar 2026).',
    );
    expect(topic?.stats.map((stat) => [stat.id, stat.value])).toEqual([
      ['live-killed', '12,345'],
      ['live-children', '2,345'],
      ['example-stat', 1234],
    ]);
  });

  it('writes the numbers and dates the way the reader’s language does', async () => {
    const [topic] = await context(exampleSnapshot).match({ ...search, locale: 'es' });
    expect(topic?.body).toBe('Según la organización API, se contaron 12.345 (a 4 mar 2026).');
  });

  it('credits the snapshot’s own source, and the stat shares its figure and date', async () => {
    const detail = await context(exampleSnapshot).statDetail('example-topic', 'live-killed', 'en');
    expect(detail).toMatchObject({
      value: '12,345',
      headerText: '12,345 counted · Example API Org · as of 4 Mar 2026',
      sourceName: 'Example API Org',
      sourceUrl: 'https://example.org/api',
      asOf: '2026-03-04',
    });
  });

  it('says the seed’s source and date while the seed is the latest snapshot', async () => {
    const seed = {
      ...exampleSnapshot,
      source: 'example-seed',
      killed: 111,
      children: 22,
      lastUpdate: '2026-01-05',
      childrenLastUpdate: '2025-12-31',
    };
    const [topic] = await context(seed).match({ ...search, locale: 'en' });
    expect(topic?.body).toBe(
      'According to the Example Seed Org, 111 were counted (as of 5 Jan 2026).',
    );
    const children = await context(seed).statDetail('example-topic', 'live-children', 'en');
    expect(children).toMatchObject({
      headerText: '22 children · Example Seed Org · breakdown as of 31 Dec 2025',
      sourceName: 'Example Seed Org',
      asOf: '2025-12-31',
    });
  });

  it('changes the content version when a figure changes, so a dismissed notice returns', async () => {
    const before = (await context(exampleSnapshot).match(search))[0];
    const after = (await context({ ...exampleSnapshot, killed: 12346 }).match(search))[0];
    expect(after?.contentVersion).not.toBe(before?.contentVersion);
  });

  it('serves no notice, and no stat, when there is no snapshot or its source is unknown', async () => {
    expect(await context(null).match(search)).toEqual([]);
    expect(await context(null).statDetail('example-topic', 'live-killed')).toBeNull();
    const unknown = { ...exampleSnapshot, source: 'somebody-else' };
    expect(await context(unknown).match(search)).toEqual([]);
    expect(await context(unknown).statDetail('example-topic', 'live-killed')).toBeNull();
  });

  it('leaves fixed stats and topics without figures untouched', async () => {
    const detail = await context(exampleSnapshot).statDetail('example-topic', 'example-stat', 'en');
    expect(detail).toMatchObject({ value: 1234, sourceName: 'Example Org', asOf: '2026-01-01' });
  });
});
