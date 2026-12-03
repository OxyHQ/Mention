import type { CasualtySnapshot } from '../../db/topicContext/casualtySnapshotRepository';
import { parseTopicConfigs, type TopicConfig } from '../../services/topicContext/topicSchema';

/** A neutral placeholder topic. Tests never use real content. */
export const exampleTopicInput = {
  id: 'example-topic',
  enabled: true,
  defaultLocale: 'en',
  match: {
    terms: {
      en: ['example-term', 'example phrase'],
      es: ['término-ejemplo'],
      de: ['Beispiel-Begriff'],
    },
    hashtags: ['ExampleTag'],
    surfaces: ['search', 'hashtag', 'trend', 'feed'],
  },
  content: {
    en: {
      title: 'Example topic',
      body: 'Example body text.',
      asOf: '2026-01-02',
      sources: [{ label: 'Example source', url: 'https://example.org/source' }],
    },
    es: { body: 'Texto de ejemplo.', sources: [] },
  },
  stats: [
    {
      id: 'example-stat',
      value: 1234,
      label: { en: 'Example stat', es: 'Estadística de ejemplo' },
      headerText: { en: 'Example stat header' },
      sourceName: { en: 'Example Org' },
      sourceUrl: 'https://example.org/stat',
      asOf: '2026-01-01',
      sourceAccounts: [
        { platform: 'mention', handle: 'example-source' },
        { platform: 'x', handle: '@example', url: 'https://example.org/x' },
      ],
      keywords: ['example-keyword'],
      reports: [{ sourceName: 'Example Reports', rssUrl: 'https://example.org/rss.xml' }],
      metadata: { note: 'internal' },
    },
  ],
  donations: [
    {
      ngoName: 'Example NGO',
      label: { en: 'Donate directly to Example NGO' },
      url: 'https://example.org/donate',
    },
  ],
  metadata: { reviewedBy: 'nobody' },
};

export function exampleTopic(overrides: Record<string, unknown> = {}): TopicConfig {
  const [topic] = parseTopicConfigs([{ ...exampleTopicInput, ...overrides }]);
  return topic as TopicConfig;
}

/** A topic whose body and stats state live figures. Neutral placeholder text. */
export function exampleLiveTopic(): TopicConfig {
  const [stat] = exampleTopicInput.stats;
  const [topic] = parseTopicConfigs([
    {
      ...exampleTopicInput,
      content: {
        en: {
          title: 'Example topic',
          body: 'According to {citation}, {killed} were counted (as of {date}).',
        },
        es: { body: 'Según {citation}, se contaron {killed} (a {date}).' },
      },
      figures: {
        series: 'example-series',
        sources: {
          'example-seed': {
            name: { en: 'Example Seed Org' },
            citation: { en: 'the Example Seed Org', es: 'la organización semilla' },
            url: 'https://example.org/seed',
          },
          'example-api': {
            name: { en: 'Example API Org' },
            citation: { en: 'the Example API Org', es: 'la organización API' },
            url: 'https://example.org/api',
          },
        },
      },
      stats: [
        {
          id: 'live-killed',
          figure: 'killed',
          label: { en: 'counted' },
          headerText: { en: '{killed} counted · {source} · as of {date}' },
          sourceAccounts: [],
        },
        {
          id: 'live-children',
          figure: 'children',
          label: { en: 'of them children' },
          headerText: { en: '{children} children · {source} · breakdown as of {date}' },
        },
        stat,
      ],
    },
  ]);
  return topic as TopicConfig;
}

export const exampleSnapshot: CasualtySnapshot = {
  source: 'example-api',
  killed: 12345,
  children: 2345,
  injured: 34567,
  lastUpdate: '2026-03-04',
  childrenLastUpdate: '2026-03-04',
  fetchedAt: new Date('2026-03-04T10:00:00Z'),
};

/** A reader of snapshots that answers with `snapshot`. */
export const snapshotsOf = (snapshot: CasualtySnapshot | null) => ({
  latest: async () => snapshot,
});
