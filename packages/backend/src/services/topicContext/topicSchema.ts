/**
 * The configuration of one topic context notice, and everything that is checked
 * about it before it can reach a reader.
 *
 * Topics are committed configuration (`topics/index.ts`), so a bad one fails at
 * review and at boot, never in front of a reader. Text is refused rather than
 * cleaned when it carries markup: Legal's wording must reach readers exactly as
 * written or not at all, and nothing here may rewrite it silently.
 */

import { TOPIC_CONTEXT_SURFACES } from '@mention/shared-types';
import { z } from 'zod';
import { CASUALTY_FIGURES } from './casualtyFigures';
import { hasStrayBrace, placeholdersIn } from './figureTemplate';

const MAX_TEXT_LENGTH = 2000;
const MAX_URL_LENGTH = 2048;

/** A BCP-47 language tag as the app's catalogs spell it: `es`, `pt-BR`. */
const localeTag = z.string().regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/);

const hasMarkup = (value: string) => /[<>]/.test(value);
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const hasControlCharacter = (value: string) =>
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);

/** Display text: never markup, never control characters. Rendered as plain text by every client. */
export const plainText = (max = MAX_TEXT_LENGTH) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !hasMarkup(value), 'must not contain markup (< or >)')
    .refine((value) => !hasControlCharacter(value), 'must not contain control characters');

/** An absolute `https:` URL. Nothing else is ever linked to or fetched. */
export const httpsUrl = z
  .string()
  .max(MAX_URL_LENGTH)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.username === '' && url.password === '';
    } catch {
      return false;
    }
  }, 'must be an absolute https URL');

/** A calendar date, `YYYY-MM-DD`. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  }, 'must be a real calendar date');

/** One value per language, at least one. */
const localized = <T extends z.ZodType>(value: T) =>
  z.record(localeTag, value).refine((map) => Object.keys(map).length > 0, 'needs a language');

/** Lower case words joined by `-` or `_`; it is part of a URL and of a feed descriptor. */
const slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/);

const link = z.strictObject({ label: plainText(200), url: httpsUrl });

/** Free-form, validated JSON for the reviewed-config / future-updater design. Never served. */
const reviewData = z.record(z.string().max(64), z.json());

/**
 * A claim somebody else makes, shown as theirs. It cannot be configured without
 * who says it (in the words of the line itself) and the document they say it in:
 * a line with no attribution or no source fails validation, so it is never served.
 */
const attributedStatement = z.strictObject({
  text: localized(plainText(500)),
  /** Who says it. The line must name them with these words. */
  attributedTo: localized(plainText(200)),
  source: z.strictObject({ label: localized(plainText(200)), url: httpsUrl, date: isoDate }),
  metadata: reviewData.optional(),
});

const topicContent = z.strictObject({
  title: plainText(200).optional(),
  body: plainText(),
  asOf: isoDate.optional(),
  sources: z.array(link).max(20).default([]),
});

/**
 * A handle on the platform it is published on. Only `mention` and `fediverse`
 * accounts can be read here. Every account is linked to its Mention profile;
 * `url` records its own page for review and is never served.
 */
const sourceAccount = z
  .strictObject({
    platform: z.enum(['mention', 'fediverse', 'x']),
    handle: z.string().max(320),
    url: httpsUrl.optional(),
  })
  .superRefine((account, context) => {
    const valid = {
      mention: /^@?[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/,
      fediverse: /^@?[A-Za-z0-9_.-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/,
      x: /^@[A-Za-z0-9_]{1,15}$/,
    }[account.platform].test(account.handle);
    if (!valid)
      context.addIssue({ code: 'custom', path: ['handle'], message: 'is not a valid handle' });
  });

const reportsFeed = z.strictObject({ sourceName: plainText(120), rssUrl: httpsUrl });

/**
 * The live figures a topic states, read from the stored snapshots of one series
 * (`casualty_snapshots`). Each snapshot names its `source`; the text that credits
 * it is here, so a topic never says "via X" about a number X did not supply.
 */
const figures = z.strictObject({
  series: slug,
  sources: z
    .record(
      slug,
      z.strictObject({
        name: localized(plainText(200)),
        citation: localized(plainText(300)),
        url: httpsUrl,
      }),
    )
    .refine((sources) => Object.keys(sources).length > 0, 'needs a source'),
});

const stat = z.strictObject({
  id: slug,
  /** A number, or the display string exactly as it must read (`"1,2 M"`). Or a live `figure`. */
  value: z.union([z.number().finite(), plainText(40)]).optional(),
  /** A live figure of the topic's series, in place of a `value`, source and date. */
  figure: z.enum(CASUALTY_FIGURES).optional(),
  label: localized(plainText(200)),
  /** The attribution line shown above the stat's feed; absent shows value and label. */
  headerText: localized(plainText()).optional(),
  /** Where a fixed value comes from; a live figure takes its snapshot's source. */
  sourceName: localized(plainText(200)).optional(),
  sourceUrl: httpsUrl.optional(),
  /** The day a fixed value describes; a live figure takes its snapshot's date. */
  asOf: isoDate.optional(),
  sourceAccounts: z.array(sourceAccount).max(10).default([]),
  /** Optional: only posts matching one of these words are shown in the stat's feed. */
  keywords: z.array(plainText(80)).max(20).default([]),
  /** Official ReliefWeb RSS feeds listed under the feed. */
  reports: z.array(reportsFeed).max(10).default([]),
  /** Where a future updater would read this figure from. Unused today, never served. */
  dataSource: z
    .object({ provider: plainText(64) })
    .catchall(z.json())
    .optional(),
  /** A figure an updater proposed for review. Never served; published figures change in review only. */
  proposed: z
    .strictObject({
      value: z.union([z.number().finite(), plainText(40)]),
      asOf: isoDate,
      sourceUrl: httpsUrl,
      fetchedAt: z.iso.datetime(),
    })
    .optional(),
  metadata: reviewData.optional(),
});

const donation = z.strictObject({
  ngoName: plainText(120),
  label: localized(plainText(200)),
  url: httpsUrl,
});

const matchRules = z.strictObject({
  /** Terms by language. All lists are matched against every query; the key is for the people maintaining them. */
  terms: z.record(localeTag, z.array(plainText(80)).max(200)).default({}),
  hashtags: z.array(plainText(80)).max(100).default([]),
  surfaces: z.array(z.enum(TOPIC_CONTEXT_SURFACES)).default([...TOPIC_CONTEXT_SURFACES]),
});

export const topicConfigSchema = z
  .strictObject({
    id: slug,
    /** A topic is served only while this is true. */
    enabled: z.boolean().default(false),
    /** The language used when a reader's has no entry. */
    defaultLocale: localeTag.default('en'),
    match: matchRules.default(() => matchRules.parse({})),
    content: localized(topicContent),
    /** Claims of third parties, each shown with who says it and the document. */
    statements: z.array(attributedStatement).max(5).default([]),
    /** Live figures for the stats and the text. */
    figures: figures.optional(),
    stats: z.array(stat).max(12).default([]),
    donations: z.array(donation).max(10).default([]),
    /** Review notes and anything else Legal wants kept with the topic. Never served. */
    metadata: reviewData.optional(),
  })
  .superRefine((topic, context) => {
    const fallback = topic.defaultLocale;
    const needsFallback = (path: (string | number)[], map: Record<string, unknown> | undefined) => {
      if (map && !(fallback in map)) {
        context.addIssue({
          code: 'custom',
          path,
          message: `needs the default language "${fallback}"`,
        });
      }
    };
    needsFallback(['content'], topic.content);
    topic.stats.forEach((entry, index) => {
      needsFallback(['stats', index, 'label'], entry.label);
      needsFallback(['stats', index, 'headerText'], entry.headerText);
      needsFallback(['stats', index, 'sourceName'], entry.sourceName);
    });
    topic.donations.forEach((entry, index) =>
      needsFallback(['donations', index, 'label'], entry.label),
    );
    topic.statements.forEach((entry, index) => {
      needsFallback(['statements', index, 'text'], entry.text);
      needsFallback(['statements', index, 'source', 'label'], entry.source.label);
      // Every language the line is written in names who says it, in that language.
      for (const [locale, text] of Object.entries(entry.text)) {
        const speaker = entry.attributedTo[locale];
        if (!speaker || !text.includes(speaker)) {
          context.addIssue({
            code: 'custom',
            path: ['statements', index, 'text', locale],
            message: 'must name who says it, as `attributedTo` words it in this language',
          });
        }
      }
    });
    topic.stats.forEach((entry, index) => {
      const at = (key: string, message: string) =>
        context.addIssue({ code: 'custom', path: ['stats', index, key], message });
      if ((entry.value === undefined) === (entry.figure === undefined)) {
        at('value', 'needs exactly one of `value` and `figure`');
      }
      if (entry.figure !== undefined) {
        if (!topic.figures) at('figure', 'needs the topic to declare `figures`');
        for (const key of ['sourceName', 'sourceUrl', 'asOf'] as const) {
          if (entry[key] !== undefined) at(key, 'comes from the snapshot for a live figure');
        }
      } else {
        for (const key of ['sourceName', 'sourceUrl', 'asOf'] as const) {
          if (entry[key] === undefined) at(key, 'is required for a fixed value');
        }
      }
    });
    if (topic.figures) {
      for (const [source, text] of Object.entries(topic.figures.sources)) {
        needsFallback(['figures', 'sources', source, 'name'], text.name);
        needsFallback(['figures', 'sources', source, 'citation'], text.citation);
      }
    }
    // A placeholder is a promise that a value will fill it. A typo must fail here,
    // not reach a reader as `{kiled}`.
    const allowed = new Set<string>(
      topic.figures ? [...CASUALTY_FIGURES, 'date', 'source', 'citation'] : [],
    );
    const checkText = (path: (string | number)[], text: string) => {
      const unknown = placeholdersIn(text).filter((name) => !allowed.has(name));
      if (unknown.length > 0) {
        context.addIssue({
          code: 'custom',
          path,
          message: `uses {${unknown.join('}, {')}}, which no figure or date fills`,
        });
      }
      if (hasStrayBrace(text)) {
        context.addIssue({
          code: 'custom',
          path,
          message: 'has a brace that is not a placeholder',
        });
      }
    };
    topic.statements.forEach((entry, index) => {
      for (const [locale, text] of Object.entries(entry.text)) {
        checkText(['statements', index, 'text', locale], text);
      }
    });
    for (const [locale, content] of Object.entries(topic.content)) {
      if (content.title) checkText(['content', locale, 'title'], content.title);
      checkText(['content', locale, 'body'], content.body);
    }
    topic.stats.forEach((entry, index) => {
      for (const key of ['label', 'headerText', 'sourceName'] as const) {
        for (const [locale, text] of Object.entries(entry[key] ?? {})) {
          checkText(['stats', index, key, locale], text);
        }
      }
    });
    topic.donations.forEach((entry, index) => {
      for (const [locale, text] of Object.entries(entry.label)) {
        checkText(['donations', index, 'label', locale], text);
      }
    });
    const seen = new Set<string>();
    topic.stats.forEach((entry, index) => {
      if (seen.has(entry.id)) {
        context.addIssue({
          code: 'custom',
          path: ['stats', index, 'id'],
          message: 'is not unique',
        });
      }
      seen.add(entry.id);
    });
  });

export type TopicConfig = z.infer<typeof topicConfigSchema>;
export type TopicStatConfig = TopicConfig['stats'][number];
export type TopicFiguresConfig = NonNullable<TopicConfig['figures']>;

/** Parses the committed topics; throws with the path of the first problem. */
export function parseTopicConfigs(raw: readonly unknown[]): readonly TopicConfig[] {
  const topics = raw.map((entry) => topicConfigSchema.parse(entry));
  const ids = new Set<string>();
  for (const topic of topics) {
    if (ids.has(topic.id)) throw new Error(`Topic context: duplicate topic id "${topic.id}"`);
    ids.add(topic.id);
  }
  return topics;
}
