import { parseTopicConfigs, type TopicConfig } from '../topicSchema';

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
