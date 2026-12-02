import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseTopicConfigs, topicConfigSchema } from '../topicSchema';
import { exampleTopicInput } from './exampleTopic';

const parse = (overrides: Record<string, unknown>) =>
  topicConfigSchema.safeParse({ ...exampleTopicInput, ...overrides });

describe('topic configuration', () => {
  it('is off unless it says otherwise', () => {
    const { enabled: _enabled, ...withoutEnabled } = exampleTopicInput;
    expect(topicConfigSchema.parse(withoutEnabled).enabled).toBe(false);
  });

  it('accepts the example topic', () => {
    expect(parse({}).success).toBe(true);
  });

  it('refuses a source, stat or donation link that is not https', () => {
    expect(
      parse({
        content: { en: { body: 'x', sources: [{ label: 'a', url: 'http://example.org' }] } },
      }).success,
    ).toBe(false);
    expect(
      parse({ donations: [{ ngoName: 'n', label: { en: 'l' }, url: 'javascript:alert(1)' }] })
        .success,
    ).toBe(false);
    expect(
      parse({
        donations: [{ ngoName: 'n', label: { en: 'l' }, url: 'https://user:pass@example.org/' }],
      }).success,
    ).toBe(false);
    const stat = { ...exampleTopicInput.stats[0], sourceUrl: 'ftp://example.org/x' };
    expect(parse({ stats: [stat] }).success).toBe(false);
    const feed = {
      ...exampleTopicInput.stats[0],
      reports: [{ sourceName: 'r', rssUrl: 'http://example.org/rss' }],
    };
    expect(parse({ stats: [feed] }).success).toBe(false);
  });

  it('refuses markup in any text', () => {
    expect(parse({ content: { en: { body: 'a <b>bold</b> claim' } } }).success).toBe(false);
    expect(parse({ content: { en: { title: '<script>', body: 'x' } } }).success).toBe(false);
    const stat = { ...exampleTopicInput.stats[0], label: { en: 'x > y' } };
    expect(parse({ stats: [stat] }).success).toBe(false);
  });

  it('needs the default language everywhere text is localized', () => {
    expect(parse({ content: { es: { body: 'x' } } }).success).toBe(false);
    const stat = { ...exampleTopicInput.stats[0], label: { es: 'x' } };
    expect(parse({ stats: [stat] }).success).toBe(false);
  });

  it('validates handles for the platform they are on', () => {
    const withAccount = (account: Record<string, string>) => ({
      stats: [{ ...exampleTopicInput.stats[0], sourceAccounts: [account] }],
    });
    expect(parse(withAccount({ platform: 'fediverse', handle: 'user@example.org' })).success).toBe(
      true,
    );
    expect(parse(withAccount({ platform: 'fediverse', handle: 'user' })).success).toBe(false);
    expect(parse(withAccount({ platform: 'mention', handle: 'a b' })).success).toBe(false);
    expect(parse(withAccount({ platform: 'x', handle: 'example' })).success).toBe(false);
    expect(parse(withAccount({ platform: 'threads', handle: '@example' })).success).toBe(false);
  });

  it('refuses a stat date that is not a calendar date', () => {
    const stat = { ...exampleTopicInput.stats[0], asOf: '2026-02-30' };
    expect(parse({ stats: [stat] }).success).toBe(false);
  });

  it('refuses duplicate stat ids and duplicate topic ids', () => {
    const stat = exampleTopicInput.stats[0];
    expect(parse({ stats: [stat, stat] }).success).toBe(false);
    expect(() => parseTopicConfigs([exampleTopicInput, exampleTopicInput])).toThrow('duplicate');
  });

  it('refuses unknown fields so a typo cannot silently drop a setting', () => {
    expect(parse({ enabld: true }).success).toBe(false);
  });

  it('keeps review-only data valid but optional', () => {
    const stat = {
      ...exampleTopicInput.stats[0],
      dataSource: { provider: 'example-provider', datasetId: 'example-dataset' },
      proposed: {
        value: 1300,
        asOf: '2026-02-01',
        sourceUrl: 'https://example.org/proposal',
        fetchedAt: '2026-02-02T00:00:00Z',
      },
    };
    expect(parse({ stats: [stat] }).success).toBe(true);
    expect(parse({ stats: [{ ...stat, proposed: { value: 1 } }] }).success).toBe(false);
  });
});

describe('the Palestine draft', () => {
  const draftPath = join(
    import.meta.dir,
    '../../../../../../docs/topic-context/palestine.draft.json',
  );
  const draft: unknown = JSON.parse(readFileSync(draftPath, 'utf8'));

  it('validates against the schema and stays off', () => {
    const topic = topicConfigSchema.parse(draft);
    expect(topic.enabled).toBe(false);
  });

  it('is not published: the registry reads no file under docs', async () => {
    const { publishedTopics } = await import('../topics');
    expect(publishedTopics.map((topic) => topic.id)).not.toContain('palestine');
  });

  it('keeps the unofficial bridges disabled and out of every fetchable field', () => {
    const topic = topicConfigSchema.parse(draft);
    for (const stat of topic.stats) {
      expect(stat.sourceAccounts.every((account) => account.platform === 'x')).toBe(true);
      expect(JSON.stringify(stat.sourceAccounts)).not.toContain('bird.makeup');
      expect(stat.metadata?.fediverseBridges).toMatchObject({ enabled: false });
    }
  });
});
