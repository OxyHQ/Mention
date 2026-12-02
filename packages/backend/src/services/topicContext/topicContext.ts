/**
 * Topic context notices: which topics apply, and what a reader is shown of them.
 *
 * The public projection is built here and nowhere else, so anything the
 * configuration keeps for review (`match`, `metadata`, `dataSource`, `proposed`)
 * has exactly one place to be left out. Nothing in this module touches posts.
 */

import { createHash } from 'node:crypto';
import type { TopicContext, TopicContextStatDetail } from '@mention/shared-types';
import { config } from '../../config';
import { compileTopicMatcher, type TopicMatchInput } from './topicMatcher';
import type { TopicConfig, TopicStatConfig } from './topicSchema';
import { publishedTopics } from './topics';

/** The text for `locale`: its exact tag, then its language, then the topic's default. */
export function pickLocalized<T>(
  map: Record<string, T>,
  locale: string | undefined,
  defaultLocale: string,
): T {
  const wanted = locale?.trim();
  const candidates = [wanted, wanted?.split('-')[0], defaultLocale];
  for (const tag of candidates) {
    if (tag && Object.hasOwn(map, tag)) return map[tag] as T;
  }
  // The schema guarantees the default language, so this is unreachable for parsed topics.
  throw new Error(`No text for "${defaultLocale}"`);
}

function projectTopic(topic: TopicConfig, locale: string | undefined): TopicContext {
  const content = pickLocalized(topic.content, locale, topic.defaultLocale);
  const text = (map: Record<string, string>) => pickLocalized(map, locale, topic.defaultLocale);
  const shown = {
    id: topic.id,
    ...(content.title ? { title: content.title } : {}),
    body: content.body,
    ...(content.asOf ? { asOf: content.asOf } : {}),
    sources: content.sources,
    stats: topic.stats.map((stat) => ({ id: stat.id, value: stat.value, label: text(stat.label) })),
    donations: topic.donations.map((donation) => ({
      ngoName: donation.ngoName,
      label: text(donation.label),
      url: donation.url,
    })),
  };
  const contentVersion = createHash('sha256')
    .update(JSON.stringify(shown))
    .digest('hex')
    .slice(0, 12);
  return { ...shown, contentVersion };
}

/** A stat reader can open: the platforms whose posts Mention can read. */
const READABLE_PLATFORMS = new Set(['mention', 'fediverse']);

export function readableSourceAccounts(stat: TopicStatConfig) {
  return stat.sourceAccounts.filter((account) => READABLE_PLATFORMS.has(account.platform));
}

export function statFeedDescriptor(topicId: string, statId: string): string {
  return `topicstat|${topicId}|${statId}`;
}

function projectStatDetail(
  topic: TopicConfig,
  stat: TopicStatConfig,
  locale: string | undefined,
): TopicContextStatDetail {
  const text = (map: Record<string, string>) => pickLocalized(map, locale, topic.defaultLocale);
  return {
    topicId: topic.id,
    id: stat.id,
    value: stat.value,
    label: text(stat.label),
    ...(stat.headerText ? { headerText: text(stat.headerText) } : {}),
    sourceName: text(stat.sourceName),
    sourceUrl: stat.sourceUrl,
    asOf: stat.asOf,
    sourceAccounts: stat.sourceAccounts.map(({ platform, handle, url }) => ({
      platform,
      handle,
      ...(url ? { url } : {}),
    })),
    ...(readableSourceAccounts(stat).length > 0
      ? { feedDescriptor: statFeedDescriptor(topic.id, stat.id) }
      : {}),
    hasReports: stat.reports.length > 0,
  };
}

export interface TopicContextOptions {
  topics: readonly TopicConfig[];
  /** The master switch; read on every call so it can change without a restart. */
  enabled: () => boolean;
}

export function createTopicContext({ topics, enabled }: TopicContextOptions) {
  const matchers = new Map(topics.map((topic) => [topic.id, compileTopicMatcher(topic)]));
  /** Both switches: the master one and the topic's own. Nothing is served unless both are on. */
  const active = (): readonly TopicConfig[] =>
    enabled() ? topics.filter((topic) => topic.enabled) : [];

  /** One stat of an enabled topic: the screen behind a tap on it. */
  const findStat = (topicId: string, statId: string) => {
    const topic = active().find((candidate) => candidate.id === topicId);
    const stat = topic?.stats.find((candidate) => candidate.id === statId);
    return topic && stat ? { topic, stat } : null;
  };

  return {
    /** The enabled topics that apply to `input`, in `locale`. */
    match(input: TopicMatchInput & { locale?: string }): TopicContext[] {
      return active()
        .filter((topic) => matchers.get(topic.id)?.(input))
        .map((topic) => projectTopic(topic, input.locale));
    },

    findStat,

    statDetail(topicId: string, statId: string, locale?: string): TopicContextStatDetail | null {
      const found = findStat(topicId, statId);
      return found ? projectStatDetail(found.topic, found.stat, locale) : null;
    },
  };
}

export const topicContext = createTopicContext({
  topics: publishedTopics,
  enabled: () => config.topicContext.enabled,
});
