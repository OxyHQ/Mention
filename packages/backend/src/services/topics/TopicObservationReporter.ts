/**
 * Tells Oxy's shared topic catalogue which topics each published post carries, so
 * the catalogue can learn which topics are related (oxy ADR 0060, decision 5).
 *
 * Mention only REPORTS. The counting, the relations and the merges are Oxy's; this
 * file builds one item per post (its topic ids) and sends them in batches.
 *
 * ## What a post contributes
 *
 * - its Stage-A topics: the closed set of generic slugs the rule-based classifier
 *   stamps at ingest, resolved to registry ids once and cached;
 * - its trend terms that are CURRENTLY a trend with a registry id. The trending
 *   batch already decides which terms deserve a topic (it resolves only terms
 *   with real volume, to keep this instance's vocabulary out of the registry), so
 *   the post's vocabulary is exactly the trends' vocabulary. A term that is not
 *   a trend yet contributes nothing, and is counted the day it becomes one.
 * - named entities and AI topics, once the AI stage reports its refs
 *   ({@link TopicObservationReporter.recordIds}).
 *
 * ## Once per post
 *
 * Oxy's counters ADD, so a post must be reported once. A post is reported when it
 * is published, by the Stage-A path, unless the AI stage is on: then the AI stage
 * reports it, with its refs, when it has them. A call that was sent is never
 * retried, because a failure does not say whether the batch landed.
 *
 * ## Cost on the request path: none
 *
 * `record*` only pushes onto an in-memory buffer. The flush (a trending read at
 * most every few minutes, one registry resolution of the closed Stage-A slugs
 * once per hour, one observation call per 500 items) runs off a timer.
 */

import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import { trending } from '../../db/schema/discovery';
import { logger } from '../../utils/logger';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { topicService } from './TopicService';

/** The `source` Mention reports under. */
export const TOPIC_OBSERVATION_SOURCE = 'mention';

/** Items one call to Oxy carries (the API's own cap). */
const ITEMS_PER_CALL = 500;
/** Buffered items that trigger a flush without waiting for the timer. */
const FLUSH_AT = 300;
const FLUSH_INTERVAL_MS = 15_000;
/** Beyond this the OLDEST items are dropped: telemetry never grows without bound. */
const MAX_BUFFERED = 5_000;
const TREND_INDEX_TTL_MS = 5 * 60 * 1000;
const SLUG_TTL_MS = 60 * 60 * 1000;

type Pending = { readonly slugs: string[]; readonly terms: string[]; readonly ids: string[] };

export interface ReportedPost {
  readonly topics?: readonly string[];
  readonly trendTerms?: readonly string[];
}

function normalizeTerm(term: string): string {
  return term.toLowerCase().trim().replace(/\s+/g, ' ');
}

export class TopicObservationReporter {
  private buffer: Pending[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private trendIndex: { at: number; byTerm: Map<string, string> } | null = null;
  private slugIds = new Map<string, { id: string; at: number }>();

  constructor(
    private readonly options: {
      enabled: () => boolean;
      now?: () => number;
    },
  ) {}

  /** A published post, by what Stage A stamped on it. Never throws, never waits. */
  recordPost(post: ReportedPost): void {
    const slugs = [...new Set(post.topics ?? [])];
    const terms = [...new Set((post.trendTerms ?? []).map(normalizeTerm).filter(Boolean))];
    this.push({ slugs, terms, ids: [] });
  }

  /** A post whose topics are already registry ids (the AI stage's refs). */
  recordIds(topicIds: readonly string[]): void {
    this.push({ slugs: [], terms: [], ids: [...new Set(topicIds)] });
  }

  private push(item: Pending): void {
    if (!this.options.enabled()) return;
    if (item.slugs.length + item.terms.length + item.ids.length === 0) return;
    this.buffer.push(item);
    if (this.buffer.length > MAX_BUFFERED) this.buffer.splice(0, this.buffer.length - MAX_BUFFERED);
    if (this.buffer.length >= FLUSH_AT) {
      void this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, FLUSH_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  /** Sends what is buffered. One flush at a time; resolves when it is done. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.flushing) return this.flushing;
    const batch = this.buffer.splice(0);
    if (batch.length === 0) return;
    this.flushing = this.send(batch)
      .catch((error: unknown) => {
        logger.warn('[TopicObservations] Reporting to the catalogue failed; batch dropped', error);
      })
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  private async send(batch: Pending[]): Promise<void> {
    const slugIds = await this.idsForSlugs(new Set(batch.flatMap((p) => p.slugs)));
    const needsTerms = batch.some((p) => p.terms.length > 0);
    const byTerm = needsTerms ? await this.trendTopicIds() : new Map<string, string>();

    const items: { topics: { topicId: string }[] }[] = [];
    for (const pending of batch) {
      const ids = new Set(pending.ids);
      for (const slug of pending.slugs) {
        const id = slugIds.get(slug);
        if (id) ids.add(id);
      }
      for (const term of pending.terms) {
        const id = byTerm.get(term);
        if (id) ids.add(id);
      }
      if (ids.size > 0) items.push({ topics: [...ids].map((topicId) => ({ topicId })) });
    }

    const oxy = getServiceOxyClient();
    for (let i = 0; i < items.length; i += ITEMS_PER_CALL) {
      await oxy.topics.observe(TOPIC_OBSERVATION_SOURCE, items.slice(i, i + ITEMS_PER_CALL));
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Registry ids of the Stage-A slugs, resolved together and remembered for an hour. */
  private async idsForSlugs(wanted: Set<string>): Promise<Map<string, string>> {
    const now = this.now();
    const result = new Map<string, string>();
    const missing: string[] = [];
    for (const slug of wanted) {
      const known = this.slugIds.get(slug);
      if (known && now - known.at < SLUG_TTL_MS) result.set(slug, known.id);
      else missing.push(slug);
    }
    if (missing.length > 0) {
      const refs = await topicService.resolveTopicRefs(missing.map((name) => ({ name })));
      for (const ref of refs) {
        if (!ref.topicId) continue;
        this.slugIds.set(ref.name, { id: ref.topicId, at: now });
        result.set(ref.name, ref.topicId);
      }
    }
    return result;
  }

  /** term -> registry id for the latest trending batch, read at most every few minutes. */
  private async trendTopicIds(): Promise<Map<string, string>> {
    const now = this.now();
    if (this.trendIndex && now - this.trendIndex.at < TREND_INDEX_TTL_MS) {
      return this.trendIndex.byTerm;
    }
    const db = getDb();
    const [latest] = await db
      .select({ at: trending.calculatedAt })
      .from(trending)
      .orderBy(desc(trending.calculatedAt))
      .limit(1);
    const byTerm = new Map<string, string>();
    if (latest) {
      const rows = await db
        .select({ name: trending.name, terms: trending.terms, topicId: trending.topicId })
        .from(trending)
        // Typed operators: a `Date` interpolated into `sql` reaches the driver unencoded.
        .where(and(eq(trending.calculatedAt, latest.at), isNotNull(trending.topicId)));
      for (const row of rows) {
        if (!row.topicId) continue;
        for (const term of row.terms ?? [row.name]) byTerm.set(normalizeTerm(term), row.topicId);
        byTerm.set(normalizeTerm(row.name), row.topicId);
      }
    }
    this.trendIndex = { at: now, byTerm };
    return byTerm;
  }
}

/** The process-wide reporter; `TOPIC_OBSERVATIONS_ENABLED=false` switches it off. */
export const topicObservationReporter = new TopicObservationReporter({
  enabled: () => config.topicObservations.enabled,
});
