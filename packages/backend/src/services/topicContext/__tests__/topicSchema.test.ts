import { describe, expect, it } from 'bun:test';
import { parseTopicConfigs, topicConfigSchema } from '../topicSchema';
import { exampleTopicInput } from '../../../__tests__/helpers/topicContextFixtures';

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

describe('live figures in a topic', () => {
  const figures = {
    series: 'example-series',
    sources: {
      'example-api': {
        name: { en: 'Example API Org' },
        citation: { en: 'the Example API Org' },
        url: 'https://example.org/api',
      },
    },
  };
  const live = (overrides: Record<string, unknown> = {}) => ({
    id: 'live-stat',
    figure: 'killed',
    label: { en: 'counted' },
    ...overrides,
  });
  const withFigures = (stats: unknown[], extra: Record<string, unknown> = {}) =>
    parse({ figures, stats, ...extra });

  it('accepts a live stat that takes its source and date from the snapshot', () => {
    expect(withFigures([live()]).success).toBe(true);
  });

  it('needs exactly one of a value and a figure', () => {
    const fixed = exampleTopicInput.stats[0];
    expect(withFigures([live({ value: 5 })]).success).toBe(false);
    expect(withFigures([{ ...fixed, value: undefined }]).success).toBe(false);
  });

  it('keeps a live stat from claiming a source or date of its own', () => {
    expect(withFigures([live({ asOf: '2026-01-01' })]).success).toBe(false);
    expect(withFigures([live({ sourceUrl: 'https://example.org/x' })]).success).toBe(false);
    expect(withFigures([live({ sourceName: { en: 'Own' } })]).success).toBe(false);
  });

  it('needs a fixed stat to say where and when', () => {
    const { asOf: _asOf, ...undated } = exampleTopicInput.stats[0];
    expect(parse({ stats: [undated] }).success).toBe(false);
  });

  it('needs the topic to declare figures for a live stat or a placeholder', () => {
    expect(parse({ stats: [live()] }).success).toBe(false);
    expect(parse({ content: { en: { body: 'Counted {killed}.' } } }).success).toBe(false);
  });

  it('refuses a placeholder nothing fills, and a stray brace, so none reaches a reader', () => {
    const body = (text: string) => ({ content: { en: { body: text } } });
    expect(withFigures([], body('Counted {killed} as of {date} by {citation}.')).success).toBe(
      true,
    );
    expect(withFigures([], body('Counted {kiled}.')).success).toBe(false);
    expect(withFigures([], body('Counted {killed.')).success).toBe(false);
    expect(withFigures([], body('Counted killed}.')).success).toBe(false);
    expect(withFigures([live({ headerText: { en: '{wounded} · {source}' } })]).success).toBe(false);
  });

  it('needs the credit text in the default language', () => {
    const noDefault = {
      ...figures,
      sources: { 'example-api': { ...figures.sources['example-api'], name: { es: 'x' } } },
    };
    expect(parse({ figures: noDefault }).success).toBe(false);
  });
});

describe('attributed statements', () => {
  const statement = {
    text: { en: 'According to the Example Panel, example claim.' },
    attributedTo: { en: 'Example Panel' },
    source: {
      label: { en: 'Example Panel report' },
      url: 'https://example.org/report.pdf',
      date: '2026-01-02',
    },
  };
  const withStatement = (overrides: Record<string, unknown>) =>
    parse({ statements: [{ ...statement, ...overrides }] }).success;

  it('accepts a claim that names who says it and links the document', () => {
    expect(withStatement({})).toBe(true);
  });

  it('refuses a line that does not name who says it, in each language', () => {
    expect(withStatement({ text: { en: 'Example claim.' } })).toBe(false);
    expect(withStatement({ attributedTo: undefined })).toBe(false);
    expect(withStatement({ text: { ...statement.text, es: 'Según otro, ejemplo.' } })).toBe(false);
  });

  it('refuses a claim without a source link, label and date, or with a non-https link', () => {
    expect(withStatement({ source: undefined })).toBe(false);
    for (const key of ['label', 'url', 'date']) {
      expect(withStatement({ source: { ...statement.source, [key]: undefined } })).toBe(false);
    }
    expect(
      withStatement({ source: { ...statement.source, url: 'http://example.org/r.pdf' } }),
    ).toBe(false);
  });
});
