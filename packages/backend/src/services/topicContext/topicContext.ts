/**
 * Topic context notices: which topics apply, and what a reader is shown of them.
 *
 * The public projection is built here and nowhere else, so anything the
 * configuration keeps for review (`match`, `metadata`, `dataSource`, `proposed`)
 * has exactly one place to be left out. Nothing in this module touches posts.
 */

import { createHash } from 'node:crypto';
import type { TopicContext, TopicContextStatDetail } from '@mention/shared-types';
import { stripHandlePrefix } from '@mention/shared-types/handle';
import { FEDERATION_NETWORKS } from '@oxy.so/federation';
import type { CasualtySnapshot } from '../../db/topicContext/casualtySnapshotRepository';
import type { CasualtyFigure } from './casualtyFigures';
import { casualtySnapshotReader } from './casualtySnapshotReader';
import { fillTemplate, formatFigure, formatFigureDate } from './figureTemplate';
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

/**
 * What fills a topic's placeholders, from ONE snapshot: the body, the stat
 * values and the stat headers all read this, so they cannot disagree.
 */
interface FigureContext {
  /** `{killed}`, `{children}`, `{injured}`, `{source}`, `{citation}`. */
  values: Record<string, string>;
  /** The day each figure describes. */
  dates: Record<CasualtyFigure, string>;
  /** The snapshot source's own page. */
  sourceUrl: string;
  /** The date the body states. */
  date: string;
}

/**
 * Resolves the figures of `topic` for `locale`, or `null` when it has none to
 * state: the topic has no `figures`, no snapshot is stored, or the snapshot's
 * source is one the topic has no credit text for. A figure is never served
 * without the words that say who supplied it.
 */
async function resolveFigures(
  topic: TopicConfig,
  locale: string | undefined,
  snapshots: SnapshotReader,
): Promise<FigureContext | 'none' | null> {
  if (!topic.figures) return 'none';
  const snapshot = await snapshots.latest(topic.figures.series);
  const source = snapshot ? topic.figures.sources[snapshot.source] : undefined;
  if (!snapshot || !source) return null;
  const language = locale ?? topic.defaultLocale;
  const text = (map: Record<string, string>) => pickLocalized(map, locale, topic.defaultLocale);
  return {
    values: {
      killed: formatFigure(snapshot.killed, language),
      children: formatFigure(snapshot.children, language),
      injured: formatFigure(snapshot.injured, language),
      source: text(source.name),
      citation: text(source.citation),
    },
    dates: {
      killed: snapshot.lastUpdate,
      injured: snapshot.lastUpdate,
      children: snapshot.childrenLastUpdate,
    },
    sourceUrl: source.url,
    date: snapshot.lastUpdate,
  };
}

/** A function that fills a stat's text with the snapshot's figures and the stat's own date. */
function statFiller(
  topic: TopicConfig,
  stat: TopicStatConfig,
  figures: FigureContext | 'none',
  locale: string | undefined,
) {
  const language = locale ?? topic.defaultLocale;
  const fill = (map: Record<string, string>) => {
    const text = pickLocalized(map, locale, topic.defaultLocale);
    if (figures === 'none') return text;
    const date = stat.figure ? figures.dates[stat.figure] : stat.asOf;
    return fillTemplate(text, {
      ...figures.values,
      ...(date ? { date: formatFigureDate(date, language) } : {}),
    });
  };
  return fill;
}

/** A stat's figure or fixed value, as the string or number the card shows. */
function statValue(stat: TopicStatConfig, figures: FigureContext | 'none') {
  if (stat.figure && figures !== 'none') return figures.values[stat.figure] as string;
  return stat.value as string | number;
}

async function projectTopic(
  topic: TopicConfig,
  locale: string | undefined,
  snapshots: SnapshotReader,
): Promise<TopicContext | null> {
  const figures = await resolveFigures(topic, locale, snapshots);
  if (figures === null) return null;
  const language = locale ?? topic.defaultLocale;
  const content = pickLocalized(topic.content, locale, topic.defaultLocale);
  const bodyValues =
    figures === 'none' ? {} : { ...figures.values, date: formatFigureDate(figures.date, language) };
  const fillBody = (text: string) => fillTemplate(text, bodyValues);
  const shown = {
    id: topic.id,
    ...(content.title ? { title: fillBody(content.title) } : {}),
    body: fillBody(content.body),
    ...(content.asOf ? { asOf: content.asOf } : {}),
    ...(topic.statements.length > 0
      ? {
          statements: topic.statements.map((statement) => ({
            text: fillBody(pickLocalized(statement.text, locale, topic.defaultLocale)),
            source: {
              label: pickLocalized(statement.source.label, locale, topic.defaultLocale),
              url: statement.source.url,
            },
          })),
        }
      : {}),
    sources: content.sources,
    stats: topic.stats.map((stat) => ({
      id: stat.id,
      value: statValue(stat, figures),
      label: statFiller(topic, stat, figures, locale)(stat.label),
    })),
    donations: topic.donations.map((donation) => ({
      ngoName: donation.ngoName,
      label: fillBody(pickLocalized(donation.label, locale, topic.defaultLocale)),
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

/** The handle of the account's Mention profile, without `@`: an X account is `name@x.com` here. */
function profileHandle({ platform, handle }: TopicStatConfig['sourceAccounts'][number]): string {
  const name = stripHandlePrefix(handle);
  return platform === 'x' ? `${name}@${FEDERATION_NETWORKS.x.domain}` : name;
}

export function statFeedDescriptor(topicId: string, statId: string): string {
  return `topicstat|${topicId}|${statId}`;
}

async function projectStatDetail(
  topic: TopicConfig,
  stat: TopicStatConfig,
  locale: string | undefined,
  snapshots: SnapshotReader,
): Promise<TopicContextStatDetail | null> {
  const figures = await resolveFigures(topic, locale, snapshots);
  if (figures === null) return null;
  const fill = statFiller(topic, stat, figures, locale);
  const live = stat.figure && figures !== 'none' ? figures : null;
  const sourceName = live ? live.values.source : stat.sourceName && fill(stat.sourceName);
  const sourceUrl = live ? live.sourceUrl : stat.sourceUrl;
  const asOf = live && stat.figure ? live.dates[stat.figure] : stat.asOf;
  if (!sourceName || !sourceUrl || !asOf) return null;
  return {
    topicId: topic.id,
    id: stat.id,
    value: statValue(stat, figures),
    label: fill(stat.label),
    ...(stat.headerText ? { headerText: fill(stat.headerText) } : {}),
    sourceName,
    sourceUrl,
    asOf,
    sourceAccounts: stat.sourceAccounts.map((account) => ({
      platform: account.platform,
      handle: profileHandle(account),
    })),
    ...(readableSourceAccounts(stat).length > 0
      ? { feedDescriptor: statFeedDescriptor(topic.id, stat.id) }
      : {}),
    hasReports: stat.reports.length > 0,
  };
}

/** Where the stored casualty snapshots are read from. */
export interface SnapshotReader {
  latest(series: string): Promise<CasualtySnapshot | null>;
}

export interface TopicContextOptions {
  topics: readonly TopicConfig[];
  snapshots: SnapshotReader;
}

export function createTopicContext({ topics, snapshots }: TopicContextOptions) {
  const matchers = new Map(topics.map((topic) => [topic.id, compileTopicMatcher(topic)]));
  /** A topic is served only while its own `enabled` is true. */
  const enabledTopics = topics.filter((topic) => topic.enabled);

  /** One stat of an enabled topic: the screen behind a tap on it. */
  const findStat = (topicId: string, statId: string) => {
    const topic = enabledTopics.find((candidate) => candidate.id === topicId);
    const stat = topic?.stats.find((candidate) => candidate.id === statId);
    return topic && stat ? { topic, stat } : null;
  };

  return {
    /** The enabled topics that apply to `input`, in `locale`. */
    async match(input: TopicMatchInput & { locale?: string }): Promise<TopicContext[]> {
      const matching = enabledTopics.filter((topic) => matchers.get(topic.id)?.(input));
      const projected = await Promise.all(
        matching.map((topic) => projectTopic(topic, input.locale, snapshots)),
      );
      return projected.filter((topic): topic is TopicContext => topic !== null);
    },

    findStat,

    async statDetail(
      topicId: string,
      statId: string,
      locale?: string,
    ): Promise<TopicContextStatDetail | null> {
      const found = findStat(topicId, statId);
      return found ? projectStatDetail(found.topic, found.stat, locale, snapshots) : null;
    },
  };
}

export const topicContext = createTopicContext({
  topics: publishedTopics,
  snapshots: casualtySnapshotReader,
});
