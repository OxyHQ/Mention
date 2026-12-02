import { describe, expect, it } from 'bun:test';
import { createTopicContext, pickLocalized } from '../topicContext';
import { exampleTopic } from './exampleTopic';

const topicContext = (enabled: boolean, topicEnabled = true) =>
  createTopicContext({ topics: [exampleTopic({ enabled: topicEnabled })], enabled: () => enabled });

const search = { surface: 'search', query: 'example-term' } as const;

describe('topic context gating', () => {
  it('serves nothing while the master switch is off', () => {
    const context = topicContext(false);
    expect(context.match(search)).toEqual([]);
    expect(context.statDetail('example-topic', 'example-stat')).toBeNull();
    expect(context.findStat('example-topic', 'example-stat')).toBeNull();
  });

  it('serves nothing while the topic itself is off', () => {
    const context = topicContext(true, false);
    expect(context.match(search)).toEqual([]);
    expect(context.statDetail('example-topic', 'example-stat')).toBeNull();
  });

  it('serves the topic when both switches are on', () => {
    expect(
      topicContext(true)
        .match(search)
        .map((topic) => topic.id),
    ).toEqual(['example-topic']);
  });

  it('reads the master switch on every call', () => {
    let on = false;
    const context = createTopicContext({ topics: [exampleTopic()], enabled: () => on });
    expect(context.match(search)).toEqual([]);
    on = true;
    expect(context.match(search)).toHaveLength(1);
  });

  it('serves nothing for a query the topic does not match', () => {
    expect(topicContext(true).match({ surface: 'search', query: 'unrelated' })).toEqual([]);
  });

  it('is empty by default: the published list has no topic', async () => {
    const { publishedTopics } = await import('../topics');
    expect(publishedTopics).toEqual([]);
  });
});

describe('topic context projection', () => {
  const [topic] = topicContext(true).match({ ...search, locale: 'en' });

  it('serves the localized text, stats and donations', () => {
    expect(topic).toMatchObject({
      id: 'example-topic',
      title: 'Example topic',
      body: 'Example body text.',
      asOf: '2026-01-02',
      sources: [{ label: 'Example source', url: 'https://example.org/source' }],
      stats: [{ id: 'example-stat', value: 1234, label: 'Example stat' }],
      donations: [
        {
          ngoName: 'Example NGO',
          label: 'Donate directly to Example NGO',
          url: 'https://example.org/donate',
        },
      ],
    });
  });

  it('never serves review-only fields or match rules', () => {
    const serialized = JSON.stringify(topic);
    for (const hidden of [
      'metadata',
      'reviewedBy',
      'internal',
      'example-term',
      'sourceAccounts',
      'dataSource',
      'proposed',
    ]) {
      expect(serialized).not.toContain(hidden);
    }
  });

  it('falls back from region to language to the default language', () => {
    const context = topicContext(true);
    expect(context.match({ ...search, locale: 'es-MX' })[0]?.body).toBe('Texto de ejemplo.');
    expect(context.match({ ...search, locale: 'fr' })[0]?.body).toBe('Example body text.');
    expect(context.match(search)[0]?.body).toBe('Example body text.');
  });

  it('changes the content version when what is shown changes', () => {
    const context = topicContext(true);
    const english = context.match({ ...search, locale: 'en' })[0];
    const spanish = context.match({ ...search, locale: 'es' })[0];
    expect(english?.contentVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(english?.contentVersion).not.toBe(spanish?.contentVersion);
    const edited = createTopicContext({
      topics: [
        exampleTopic({
          content: { en: { ...exampleTopic().content.en, body: 'Changed text.' } },
        }),
      ],
      enabled: () => true,
    }).match(search)[0];
    expect(edited?.contentVersion).not.toBe(english?.contentVersion);
  });

  it('describes a stat with the feed of its readable accounts only', () => {
    const detail = topicContext(true).statDetail('example-topic', 'example-stat', 'en');
    expect(detail).toMatchObject({
      topicId: 'example-topic',
      value: 1234,
      label: 'Example stat',
      headerText: 'Example stat header',
      sourceName: 'Example Org',
      sourceUrl: 'https://example.org/stat',
      asOf: '2026-01-01',
      feedDescriptor: 'topicstat|example-topic|example-stat',
      hasReports: true,
      sourceAccounts: [
        { platform: 'mention', handle: 'example-source' },
        { platform: 'x', handle: '@example', url: 'https://example.org/x' },
      ],
    });
    expect(JSON.stringify(detail)).not.toContain('internal');
  });

  it('offers no feed when no source account can be read', () => {
    const stat = {
      ...exampleTopic().stats[0],
      sourceAccounts: [{ platform: 'x', handle: '@example' }],
    };
    const context = createTopicContext({
      topics: [exampleTopic({ stats: [stat] })],
      enabled: () => true,
    });
    expect(context.statDetail('example-topic', 'example-stat')?.feedDescriptor).toBeUndefined();
  });
});

describe('pickLocalized', () => {
  it('prefers the exact tag, then the language, then the default', () => {
    const map = { en: 'e', 'pt-BR': 'br', pt: 'p' };
    expect(pickLocalized(map, 'pt-BR', 'en')).toBe('br');
    expect(pickLocalized(map, 'pt-PT', 'en')).toBe('p');
    expect(pickLocalized(map, 'ja', 'en')).toBe('e');
  });
});
