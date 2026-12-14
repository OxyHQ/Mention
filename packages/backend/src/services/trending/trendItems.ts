/**
 * From SCORED terms to the rows a batch stores.
 *
 * Detection says what was measured and scoring says which measurements make the
 * cut; this module answers everything else a stored row needs — what the trend
 * is called, how it is filed, when its current run began, how the term was
 * WRITTEN, and whether the shared Topic registry knows it.
 *
 * Everything expensive here is scoped to the trends that actually made the cut
 * (at most `MtnConfig.trending.detection.maxTrends`), never to the candidate
 * space — which is the whole corpus's vocabulary.
 */

import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { cashtagForTrendTerm, isCashtagTrendTerm, MtnConfig } from '@mention/shared-types';
import { TopicType } from '@oxy.so/core';
import { getDb } from '../../db/postgres';
import { trending, TrendingType } from '../../db/schema/discovery';
import { logger } from '../../utils/logger';
import { topicService } from '../topics/TopicService';
import { loadExcerptsByTerm } from './trendExcerpts';
import {
  deriveTrendLabel,
  fallbackTrendLabel,
  TREND_LABEL_VERSION,
  categoryOfConcept,
  type TrendLabel,
} from './trendLabeling';
import {
  resolveTrendFirstSeenAt,
  resolveTrendStartedAt,
  scoreTrendCandidate,
  type ScoredTrend,
} from './trendScoring';
import { remeasureTermGroups, type TermCandidate, type TrendWindow } from './trendDetection';
import { groupRowsByPresentedName } from './trendIdentity';
import type { TrendCategory, TrendScope, TrendStatus } from '@mention/shared-types';
import { conceptLabels, resolveTrendConcept } from './conceptRegistry';

export interface TrendItem {
  type: TrendingType;
  /** The term (retrieval key). */
  name: string;
  /** Every term the row stands for, `name` first. One element unless merged. */
  terms: string[];
  /** What a reader sees. Never the bare term unless labelling produced nothing better. */
  displayName: string;
  category: TrendCategory;
  description: string;
  score: number;
  burstScore: number;
  volume: number;
  authorCount: number;
  momentum: number;
  startedAt: Date;
  /** First appearance within the onset lookback — what `new` is measured from. */
  firstSeenAt: Date;
  status?: TrendStatus;
  actorIds: string[];
  languages: string[];
  regions: string[];
  scope: TrendScope;
  conceptId?: string;
  localizedLabels: Record<string, string>;
  topicId?: string;
}

/**
 * Which of the three `TrendingType` values a row gets.
 *
 * Provenance only — how the term was WRITTEN, not how it was scored. It exists
 * because `GET /trending?type=` is a public filter and because a term backed by
 * a real Topic document routes to a topic page. The hashtag test is a majority:
 * a term most of whose posts spelled it with a `#` is a hashtag; a term people
 * mostly just wrote is an entity.
 */
export function resolveTrendType(input: {
  term: string;
  hasTopic: boolean;
  topicVolume: number;
  hashtagVolume: number;
  volume: number;
}): TrendingType {
  // A term the CLASSIFIER produced is a topic, whether or not the shared Topic
  // registry resolved a document for it. Those are two different facts and only
  // the first is about what the term IS: registry resolution is a remote call
  // that can return nothing for a slug this instance classifies perfectly well,
  // and gating the type on it filed `politics` as an `entity` on the live list.
  // The registry linkage still rides separately, in `topicId`.
  // A cashtag's term (`$fair`) is what it is however it was written: only a
  // cashtag's term starts with `$`.
  if (isCashtagTrendTerm(input.term)) return TrendingType.CASHTAG;
  if (input.hasTopic || input.topicVolume > 0) return TrendingType.TOPIC;
  return input.hashtagVolume * 2 >= input.volume ? TrendingType.HASHTAG : TrendingType.ENTITY;
}

/**
 * Turn scored terms into the rows a batch stores: label, category, onset,
 * provenance type and registry linkage.
 *
 * Everything expensive here is scoped to the trends that actually made the
 * cut (at most `MtnConfig.trending.detection.maxTrends`), never to the
 * candidate space — which is the whole corpus's vocabulary.
 */
export async function buildTrendItems(
  ranked: readonly ScoredTrend[],
  candidates: readonly TermCandidate[],
  calculatedAt: Date,
  window: TrendWindow,
): Promise<TrendItem[]> {
  if (ranked.length === 0) return [];

  const byTerm = new Map(candidates.map((candidate) => [candidate.measurement.term, candidate]));
  const terms = ranked.map((trend) => trend.term);

  const appearances = await loadTrendAppearances(terms, calculatedAt);
  const startedAt = new Map(
    terms.map((term) => [term, resolveTrendStartedAt(appearances.get(term) ?? [], calculatedAt)]),
  );
  const firstSeenAt = new Map(
    terms.map((term) => [term, resolveTrendFirstSeenAt(appearances.get(term) ?? [], calculatedAt)]),
  );

  // Only terms the CLASSIFIER produced are looked up in the topic registry.
  // `resolveNames` is a write-through registry call, so handing it arbitrary
  // words extracted from prose would fill the shared Topic registry with this
  // instance's vocabulary — a side effect trending has no business causing.
  const topicTerms = terms.filter((term) => (byTerm.get(term)?.topicVolume ?? 0) > 0);
  const [labels, topicMap] = await Promise.all([
    resolveTrendLabels(ranked, startedAt, byTerm),
    topicService.resolveNames(topicTerms.map((name) => ({ name, type: TopicType.TOPIC }))),
  ]);

  const items = ranked.map((trend): TrendItem => {
    const candidate = byTerm.get(trend.term);
    const topicDoc = topicMap.get(trend.term);
    const label = labels.get(trend.term) ?? fallbackTrendLabel(trend.term);
    const languages = candidate?.languages ?? [];
    const regions = candidate?.regions ?? [];
    const concept = resolveTrendConcept(trend.term, languages);

    return {
      type: resolveTrendType({
        term: trend.term,
        hasTopic: Boolean(topicDoc),
        topicVolume: candidate?.topicVolume ?? 0,
        hashtagVolume: candidate?.hashtagVolume ?? 0,
        volume: trend.volume,
      }),
      name: trend.term,
      terms: candidate?.members ?? [trend.term],
      displayName: concept?.labels[languages[0]] ?? concept?.labels.und ?? label.displayName,
      category: categoryOfConcept(concept?.topic) ?? label.category,
      description: '',
      score: trend.score,
      burstScore: trend.burstScore,
      volume: trend.volume,
      authorCount: trend.authorCount,
      momentum: trend.momentum,
      startedAt: startedAt.get(trend.term) ?? calculatedAt,
      firstSeenAt: firstSeenAt.get(trend.term) ?? calculatedAt,
      ...(trend.status ? { status: trend.status } : {}),
      actorIds: candidate?.actorIds ?? [],
      languages,
      regions,
      scope: resolveTrendScope(languages, regions),
      ...(concept ? { conceptId: concept.id } : {}),
      localizedLabels: conceptLabels(concept),
      ...(topicDoc ? { topicId: topicDoc._id.toString() } : {}),
    };
  });

  return mergeRowsPresentingOneName(items, window);
}

/**
 * Rows that present the same NAME become one row.
 *
 * Two rows labelled alike cannot be told apart by the reader, so showing both
 * is showing one subject twice. The surviving row is the group's
 * highest-volume term, re-measured over the union of its members: volume and
 * authors are distinct counts over the posts, so a post carrying two members is
 * counted once. The row's label is unchanged — every member already presents it.
 *
 * Fail-soft. If re-measuring fails, or the merged numbers no longer clear the
 * scoring floors, the representative keeps its own measurement and the
 * duplicates are still dropped: the list never shows one name twice.
 */
async function mergeRowsPresentingOneName(
  items: readonly TrendItem[],
  window: TrendWindow,
): Promise<TrendItem[]> {
  const groups = groupRowsByPresentedName(
    items.map((item) => ({ term: item.name, displayName: item.displayName, volume: item.volume })),
  );
  if (groups.length === 0) return [...items];

  const byName = new Map(items.map((item) => [item.name, item]));
  let measured = new Map<string, TermCandidate>();
  try {
    measured = await remeasureTermGroups(window, groups);
  } catch (error) {
    logger.warn(
      '[Trending] Re-measuring rows that present one name failed; keeping representatives',
      {
        error,
      },
    );
  }

  const replaced = new Map<string, TrendItem>();
  const absorbed = new Set<string>();
  for (const group of groups) {
    const [representative, ...duplicates] = group;
    if (!representative) continue;
    for (const term of duplicates) absorbed.add(term);

    const item = byName.get(representative);
    const candidate = measured.get(representative);
    const scored = candidate ? scoreTrendCandidate(candidate.measurement) : null;
    if (!item || !candidate || !scored) {
      logger.info('[Trending] Rows presenting one name kept their representative', {
        name: item?.displayName ?? representative,
        duplicates: duplicates.length,
      });
      continue;
    }

    const members = group
      .map((term) => byName.get(term))
      .filter((member): member is TrendItem => Boolean(member));
    const languages = candidate.languages;
    const regions = candidate.regions;
    replaced.set(representative, {
      ...item,
      terms: candidate.members,
      score: scored.score,
      burstScore: scored.burstScore,
      volume: scored.volume,
      authorCount: scored.authorCount,
      momentum: scored.momentum,
      status: scored.status,
      startedAt: new Date(Math.min(...members.map((member) => member.startedAt.getTime()))),
      firstSeenAt: new Date(Math.min(...members.map((member) => member.firstSeenAt.getTime()))),
      actorIds: candidate.actorIds,
      languages,
      regions,
      scope: resolveTrendScope(languages, regions),
    });
  }

  if (replaced.size === 0 && absorbed.size === 0) return [...items];
  logger.info('[Trending] Merged rows that presented one name', {
    groups: groups.length,
    merged: replaced.size,
    dropped: absorbed.size,
  });

  return items
    .filter((item) => !absorbed.has(item.name))
    .map((item) => replaced.get(item.name) ?? item)
    .sort(
      (left, right) =>
        right.score - left.score ||
        right.volume - left.volume ||
        left.name.localeCompare(right.name),
    );
}

export function resolveTrendScope(
  languages: readonly string[],
  regions: readonly string[],
): TrendScope {
  if (languages.length > 1 && regions.length > 1) return 'global';
  if (languages.length > 1) return 'multilingual';
  if (regions.length > 0) return 'regional';
  if (languages.length > 0) return 'language';
  return 'community';
}

/**
 * The batch timestamps each term has appeared in, within the onset lookback —
 * the input {@link resolveTrendStartedAt} reconstructs a run from, and
 * {@link resolveTrendFirstSeenAt} reads the first appearance from.
 *
 * Served by the `(name, calculated_at, type)` unique index (an exact prefix),
 * the same one the sparkline's range scan uses. Fail-soft: without history
 * every trend simply starts now, which is what a first-ever batch genuinely
 * means.
 */
export async function loadTrendAppearances(
  terms: readonly string[],
  calculatedAt: Date,
): Promise<Map<string, Date[]>> {
  const byTerm = new Map<string, Date[]>();
  if (terms.length === 0) return byTerm;

  try {
    const cutoff = new Date(calculatedAt.getTime() - MtnConfig.trending.detection.onsetLookbackMs);
    const rows = await getDb()
      .select({ name: trending.name, calculatedAt: trending.calculatedAt })
      .from(trending)
      .where(and(inArray(trending.name, [...terms]), gte(trending.calculatedAt, cutoff)));

    for (const row of rows) {
      const existing = byTerm.get(row.name);
      if (existing) existing.push(row.calculatedAt);
      else byTerm.set(row.name, [row.calculatedAt]);
    }
  } catch (error) {
    logger.warn('[Trending] Onset history lookup failed; trends will start now', { error });
  }

  return byTerm;
}

/**
 * A label per ranked term: reused when the CURRENT run already has one,
 * generated for the rest.
 *
 * Reuse is scoped to the run (`calculatedAt >= startedAt`) and that boundary
 * is the whole point. Within a run the story is the same story, so renaming it
 * under a reader mid-scroll would be a bug; across runs the term is about
 * something new — `orioles` was a trade last week and is a no-hitter today —
 * so carrying the old headline forward would be worse than having none.
 */
/** A cashtag's row name (`$FAIR`): its symbol, as written in a post. */
export function cashtagTrendLabel(term: string): TrendLabel | undefined {
  const entry = cashtagForTrendTerm(term);
  return entry ? { displayName: `$${entry.symbol}`, category: 'other' } : undefined;
}

async function resolveTrendLabels(
  ranked: readonly ScoredTrend[],
  startedAt: ReadonlyMap<string, Date>,
  candidates: ReadonlyMap<string, TermCandidate>,
): Promise<Map<string, TrendLabel>> {
  const labels = new Map<string, TrendLabel>();
  // A cashtag is named by the registry, never labelled from its posts.
  for (const trend of ranked) {
    const label = cashtagTrendLabel(trend.term);
    if (label) labels.set(trend.term, label);
  }
  // The term a row's name is derived from: its own, unless a merged row's
  // fuller member names the story better (see `pickLabelTerm`).
  const labelTermOf = (term: string): string => candidates.get(term)?.labelTerm ?? term;

  try {
    const earliestRun = Math.min(
      ...ranked.map((trend) => startedAt.get(trend.term)?.getTime() ?? Date.now()),
    );
    const rows = await getDb()
      .select({
        name: trending.name,
        displayName: trending.displayName,
        category: trending.category,
        calculatedAt: trending.calculatedAt,
      })
      .from(trending)
      .where(
        and(
          inArray(
            trending.name,
            ranked.map((trend) => trend.term),
          ),
          gte(trending.calculatedAt, new Date(earliestRun)),
          sql`${trending.displayName} is not null`,
          // Only a label THESE rules produced may be carried forward. An older
          // one is re-derived, so a rules fix reaches a run already in progress
          // instead of waiting for it to end. `=` is total here because the
          // `is not null` above has already excluded the rows where a NULL
          // `label_version` would make the comparison NULL.
          eq(trending.labelVersion, TREND_LABEL_VERSION),
        ),
      )
      .orderBy(desc(trending.calculatedAt));

    for (const row of rows) {
      // Sorted newest-first, so the first row seen for a term is its latest
      // label; the per-term run boundary is re-checked here because the query
      // could only narrow to the EARLIEST run across all of them.
      if (labels.has(row.name) || row.displayName === null) continue;
      // A stored label for such a row was derived from the representative; the
      // name it should carry now comes from the member, so it is re-derived.
      if (labelTermOf(row.name) !== row.name) continue;
      const runStart = startedAt.get(row.name);
      if (runStart && row.calculatedAt < runStart) continue;
      labels.set(row.name, { displayName: row.displayName, category: row.category ?? 'other' });
    }
  } catch (error) {
    logger.warn('[Trending] Label reuse lookup failed; relabelling from scratch', { error });
  }

  const unlabelled = ranked
    .filter((trend) => !labels.has(trend.term))
    .slice(0, MtnConfig.trending.labeling.maxPerBatch);

  const excerptsByTerm = await loadExcerptsByTerm([
    ...new Set(unlabelled.map((trend) => labelTermOf(trend.term))),
  ]);
  for (const trend of unlabelled) {
    const labelTerm = labelTermOf(trend.term);
    labels.set(
      trend.term,
      deriveTrendLabel({ term: labelTerm, excerpts: excerptsByTerm.get(labelTerm) ?? [] }),
    );
  }

  // Anything past the per-batch labelling cap still needs a presentable name.
  for (const trend of ranked) {
    if (!labels.has(trend.term)) labels.set(trend.term, fallbackTrendLabel(trend.term));
  }

  return labels;
}
