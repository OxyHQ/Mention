import type { TopicContext, TopicContextStatDetail } from '@mention/shared-types';

/** A neutral placeholder notice. Tests never use real content. */
export const exampleNotice: TopicContext = {
  id: 'example-topic',
  contentVersion: 'v1',
  title: 'Example topic',
  body: 'Example body text.',
  statements: [
    {
      text: 'According to the Example Panel, example claim.',
      source: { label: 'Example Panel report', url: 'https://example.org/report.pdf' },
    },
  ],
  asOf: '2026-01-02',
  sources: [{ label: 'Example source', url: 'https://example.org/source' }],
  stats: [
    { id: 'example-stat', value: 1234, label: 'Example stat' },
    { id: 'example-text-stat', value: '1,2 M', label: 'Example text stat' },
  ],
  donations: [
    {
      ngoName: 'Example NGO',
      label: 'Donate to Example NGO',
      url: 'https://example.org/donate',
    },
  ],
};

export const exampleDetail: TopicContextStatDetail = {
  topicId: 'example-topic',
  id: 'example-stat',
  value: 1234,
  label: 'Example stat',
  headerText: 'Example stat header line',
  sourceName: 'Example Org',
  sourceUrl: 'https://example.org/stat',
  asOf: '2026-01-01',
  sourceAccounts: [{ platform: 'x', handle: '@example-source', url: 'https://example.org/x' }],
  hasReports: false,
};
