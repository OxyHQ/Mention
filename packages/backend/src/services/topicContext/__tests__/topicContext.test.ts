import { describe, expect, it } from 'bun:test';
import { createTopicContext, pickLocalized } from '../topicContext';
import { exampleTopic, snapshotsOf } from './exampleTopic';

const topicContext = (enabled: boolean, topicEnabled = true) =>
  createTopicContext({
    topics: [exampleTopic({ enabled: topicEnabled })],
    snapshots: snapshotsOf(null),
    enabled: () => enabled,
  });

const search = { surface: 'search', query: 'example-term' } as const;

describe('topic context gating', () => {
  it('serves nothing while the master switch is off', async () => {
    const context = topicContext(false);
    expect(await context.match(search)).toEqual([]);
    expect(await context.statDetail('example-topic', 'example-stat')).toBeNull();
    expect(context.findStat('example-topic', 'example-stat')).toBeNull();
  });

  it('serves nothing while the topic itself is off', async () => {
    const context = topicContext(true, false);
    expect(await context.match(search)).toEqual([]);
    expect(await context.statDetail('example-topic', 'example-stat')).toBeNull();
  });

  it('serves the topic when both switches are on', async () => {
    const topics = await topicContext(true).match(search);
    expect(topics.map((topic) => topic.id)).toEqual(['example-topic']);
  });

  it('reads the master switch on every call', async () => {
    let on = false;
    const context = createTopicContext({
      topics: [exampleTopic()],
      snapshots: snapshotsOf(null),
      enabled: () => on,
    });
    expect(await context.match(search)).toEqual([]);
    on = true;
    expect(await context.match(search)).toHaveLength(1);
  });

  it('serves nothing for a query the topic does not match', async () => {
    expect(await topicContext(true).match({ surface: 'search', query: 'unrelated' })).toEqual([]);
  });
});

describe('topic context projection', () => {
  const projected = async (locale?: string) =>
    (await topicContext(true).match({ ...search, locale }))[0];

  it('serves the localized text, stats and donations', async () => {
    expect(await projected('en')).toMatchObject({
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

  it('never serves review-only fields or match rules', async () => {
    const serialized = JSON.stringify(await projected('en'));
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

  it('falls back from region to language to the default language', async () => {
    expect((await projected('es-MX'))?.body).toBe('Texto de ejemplo.');
    expect((await projected('fr'))?.body).toBe('Example body text.');
    expect((await projected())?.body).toBe('Example body text.');
  });

  it('changes the content version when what is shown changes', async () => {
    const english = await projected('en');
    const spanish = await projected('es');
    expect(english?.contentVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(english?.contentVersion).not.toBe(spanish?.contentVersion);
    const edited = createTopicContext({
      topics: [
        exampleTopic({
          content: { en: { ...exampleTopic().content.en, body: 'Changed text.' } },
        }),
      ],
      snapshots: snapshotsOf(null),
      enabled: () => true,
    });
    expect((await edited.match(search))[0]?.contentVersion).not.toBe(english?.contentVersion);
  });

  it('describes a stat with the feed of its readable accounts only', async () => {
    const detail = await topicContext(true).statDetail('example-topic', 'example-stat', 'en');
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

  it('offers no feed when no source account can be read', async () => {
    const stat = {
      ...exampleTopic().stats[0],
      sourceAccounts: [{ platform: 'x', handle: '@example' }],
    };
    const context = createTopicContext({
      topics: [exampleTopic({ stats: [stat] })],
      snapshots: snapshotsOf(null),
      enabled: () => true,
    });
    const detail = await context.statDetail('example-topic', 'example-stat');
    expect(detail?.feedDescriptor).toBeUndefined();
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
