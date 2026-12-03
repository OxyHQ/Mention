import { describe, expect, it } from 'bun:test';
import { config } from '../../../config';
import { createTopicContext } from '../topicContext';
import { publishedTopics } from '../topics';
import type { TopicConfig } from '../topicSchema';
import { exampleSnapshot, snapshotsOf } from './exampleTopic';

const palestine = publishedTopics.find((topic) => topic.id === 'palestine') as TopicConfig;

/** The figures Legal's file carried; none may be written into anything served. */
const COMMITTED_FIGURES = [
  '74710',
  '74.710',
  '74,710',
  '176131',
  '176.131',
  '176,131',
  '21976',
  '21.976',
  '21,976',
];

/** The topic as published, with a search term so it can be matched. */
const searchable = {
  ...palestine,
  match: { ...palestine.match, terms: { en: ['example-term'] } },
};

const api = {
  ...exampleSnapshot,
  source: 'tech-for-palestine',
  killed: 80001,
  children: 30002,
  injured: 190003,
  lastUpdate: '2026-12-02',
  childrenLastUpdate: '2026-12-02',
};
const seed = {
  ...exampleSnapshot,
  source: 'ocha',
  killed: 74710,
  children: 21976,
  injured: 176131,
  lastUpdate: '2026-11-18',
  childrenLastUpdate: '2026-10-07',
};

const served = (snapshot: typeof api) =>
  createTopicContext({
    topics: [searchable],
    snapshots: snapshotsOf(snapshot),
    enabled: () => true,
  });

async function everythingServed(snapshot: typeof api, locale: string) {
  const context = served(snapshot);
  const topics = await context.match({ surface: 'search', query: 'example-term', locale });
  const details = await Promise.all(
    palestine.stats.map((stat) => context.statDetail('palestine', stat.id, locale)),
  );
  return { topics, details, text: JSON.stringify({ topics, details }) };
}

describe('the published Palestine topic', () => {
  it('is published and enabled, so only TOPIC_CONTEXT_ENABLED decides whether it is served', () => {
    expect(palestine.enabled).toBe(true);
    expect(config.topicContext.enabled).toBe(false);
  });

  it('matches nothing until Legal supplies match terms and hashtags', async () => {
    expect(palestine.match.hashtags).toEqual([]);
    expect(Object.values(palestine.match.terms).flat()).toEqual([]);
    const context = createTopicContext({
      topics: [palestine],
      snapshots: snapshotsOf(api),
      enabled: () => true,
    });
    for (const query of ['gaza', 'palestine', 'example-term']) {
      expect(await context.match({ surface: 'search', query })).toEqual([]);
    }
    expect(await context.match({ surface: 'hashtag', hashtag: 'gaza' })).toEqual([]);
  });

  it('states the live figures of the latest snapshot, in both languages', async () => {
    const english = await everythingServed(api, 'en');
    expect(english.topics[0]?.body).toContain('80,001');
    expect(english.details.map((detail) => detail?.value).slice(0, 3)).toEqual([
      '80,001',
      '30,002',
      '190,003',
    ]);
    const spanish = await everythingServed(api, 'es');
    expect(spanish.topics[0]?.body).toContain('80.001');
    expect(spanish.text).toContain('2 dic 2026');
  });

  it('shares one figure, source and date between the body and the killed tile', async () => {
    for (const [snapshot, source, date] of [
      [api, 'Tech for Palestine', '2 Dec 2026'],
      [seed, 'OCHA', '18 Nov 2026'],
    ] as const) {
      const { topics, details } = await everythingServed(snapshot, 'en');
      const figure = snapshot.killed.toLocaleString('en');
      expect(topics[0]?.body).toContain(`${figure} people have been killed`);
      expect(topics[0]?.body).toContain(`(as of ${date})`);
      expect(topics[0]?.body).toContain(source);
      const killed = details[0];
      expect(killed?.value).toBe(figure);
      expect(killed?.headerText).toContain(figure);
      expect(killed?.headerText).toContain(`as of ${date}`);
      expect(killed?.sourceName).toContain(source);
    }
  });

  it('credits the API by name once it has answered, and OCHA while the seed is the latest', async () => {
    const live = await everythingServed(api, 'en');
    expect(live.details[0]?.sourceName).toBe('Gaza Ministry of Health, via Tech for Palestine');
    expect(live.details[0]?.sourceUrl).toBe(
      'https://data.techforpalestine.org/api/v3/summary.json',
    );
    const fromSeed = await everythingServed(seed, 'es');
    expect(fromSeed.details[0]?.sourceName).toBe('Ministerio de Sanidad de Gaza, vía OCHA');
    expect(fromSeed.details[0]?.headerText).toContain('a 18 nov 2026');
    expect(fromSeed.details[1]?.headerText).toContain('desglose a 7 oct 2026');
  });

  it('writes no committed casualty number into anything served while the snapshot differs', async () => {
    for (const locale of ['en', 'es']) {
      const { text } = await everythingServed(api, locale);
      for (const figure of COMMITTED_FIGURES) expect(text).not.toContain(figure);
    }
  });

  it('keeps the figures of other sources as committed, fixed stats', async () => {
    const { details } = await everythingServed(api, 'en');
    expect(details.slice(3).map((detail) => detail?.id)).toEqual([
      'displaced',
      'food_insecurity',
      'child_malnutrition',
    ]);
    for (const stat of palestine.stats.slice(3)) {
      expect(stat.figure).toBeUndefined();
      expect(stat.value).toBeDefined();
    }
  });

  it('serves the eight sources and the three approved donation links, https only', async () => {
    const { topics } = await everythingServed(api, 'en');
    expect(topics[0]?.sources).toHaveLength(8);
    expect(topics[0]?.donations.map((donation) => donation.ngoName)).toEqual([
      'Médicos Sin Fronteras (MSF España)',
      'Oxfam Intermón',
      'Acción contra el Hambre',
    ]);
    const urls = [...(topics[0]?.sources ?? []), ...(topics[0]?.donations ?? [])].map(
      (link) => link.url,
    );
    expect(urls.every((url) => url.startsWith('https://'))).toBe(true);
  });

  it('keeps the unofficial bridges disabled and out of every fetchable field', () => {
    for (const stat of palestine.stats) {
      expect(stat.sourceAccounts.every((account) => account.platform === 'x')).toBe(true);
      expect(JSON.stringify(stat.sourceAccounts)).not.toContain('bird.makeup');
      expect(stat.metadata?.fediverseBridges).toMatchObject({ enabled: false });
    }
  });
});
