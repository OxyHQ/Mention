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

const topicContent = z.strictObject({
  title: plainText(200).optional(),
  body: plainText(),
  asOf: isoDate.optional(),
  sources: z.array(link).max(20).default([]),
});

/**
 * A handle on the platform it is published on. Only `mention` and `fediverse`
 * accounts can be read here; an `x` account is shown as a link to its page.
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

/** Free-form, validated JSON for the reviewed-config / future-updater design. Never served. */
const reviewData = z.record(z.string().max(64), z.json());

const stat = z.strictObject({
  id: slug,
  /** A number, or the display string exactly as it must read (`"1,2 M"`). */
  value: z.union([z.number().finite(), plainText(40)]),
  label: localized(plainText(200)),
  /** The attribution line shown above the stat's feed; absent shows value and label. */
  headerText: localized(plainText()).optional(),
  sourceName: localized(plainText(200)),
  sourceUrl: httpsUrl,
  asOf: isoDate,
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
    /** Both this and `TOPIC_CONTEXT_ENABLED` must be true for anything to be served. */
    enabled: z.boolean().default(false),
    /** The language used when a reader's has no entry. */
    defaultLocale: localeTag.default('en'),
    match: matchRules.default(() => matchRules.parse({})),
    content: localized(topicContent),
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
