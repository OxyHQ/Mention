/**
 * The totals an import already holds: a Bluesky post view, an ActivityPub object,
 * a Mastodon API status, an FxTwitter timeline entry. Capturing them sends no
 * request.
 *
 * An import never waits for it and never fails because of it. In `enforce` what
 * is captured goes into one bounded queue per process, drained by one writer (at
 * most one database connection), and a full queue drops what is new: the next
 * read of the payload, or a view, brings it again.
 */

import { inArray } from 'drizzle-orm';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import type { PostOriginSource } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { findPostsByFederatedObjects } from '../shared/upstreamPostKey';
import { hasOriginTotal, type OriginCounts } from './counts';
import { type OriginObservation, recordOriginTotals } from './record';
import { tallyOrigin } from './tally';
import { isOriginCountable, payloadSpeaksForOrigin } from './target';

export const MAX_PENDING_CAPTURES = 2_000;
const BATCH = 50;

export interface OriginCapture {
  /** The object id the payload is about, as the payload names it. */
  objectUri: string;
  counts: OriginCounts;
}

/** Whether the import stored the post just now, already held it, or cannot say. */
export type CapturedPost = 'new' | 'stored' | 'unknown';

interface Pending {
  source: PostOriginSource;
  counts: OriginCounts;
  post: CapturedPost;
  observedAt: Date;
}

const pending = new Map<string, Pending>();
let draining = false;
let idle: Array<() => void> = [];

/** Test seam: forget what is queued. */
export function resetOriginCapture(): void {
  pending.clear();
}

/** Test seam: resolves once nothing is being written. */
export function originCaptureIdle(): Promise<void> {
  if (!draining) return Promise.resolve();
  return new Promise((resolve) => idle.push(resolve));
}

function countCapture(
  source: PostOriginSource,
  post: CapturedPost,
  result: string,
  amount = 1,
): void {
  metrics.incrementCounter('federation_origin_totals_total', amount, {
    mode: config.federation.originTotals,
    source,
    via: 'import',
    post,
    result,
  });
  tallyOrigin('import', source, result, amount);
}

/**
 * Take the totals `items` carry. Only what a payload says about its own origin is
 * taken (`payloadSpeaksForOrigin`): a bridge's or a mirror's copy reports its
 * own numbers. Never throws, never awaits anything.
 */
export function captureOriginTotals(
  source: PostOriginSource,
  items: ReadonlyArray<OriginCapture & { post?: CapturedPost }>,
): void {
  const mode = config.federation.originTotals;
  if (mode === 'off') return;
  const observedAt = new Date();
  for (const { objectUri, counts, post = 'unknown' } of items) {
    if (!payloadSpeaksForOrigin(source, objectUri)) continue;
    // A post that has a row may fall back to zero; the view refresh sees that.
    if (!hasOriginTotal(counts)) {
      countCapture(source, post, 'empty');
      continue;
    }
    if (mode === 'shadow') {
      countCapture(source, post, 'would_record');
      continue;
    }
    const queued = pending.get(objectUri);
    if (queued) {
      // Two payloads about one post fill each other's gaps; the later one wins.
      queued.counts = { ...queued.counts, ...counts };
      queued.observedAt = observedAt;
      continue;
    }
    if (pending.size >= MAX_PENDING_CAPTURES) {
      countCapture(source, post, 'dropped');
      continue;
    }
    pending.set(objectUri, { source, counts, post, observedAt });
  }
  if (!draining && pending.size > 0) {
    draining = true;
    // A macrotask later, so the import's own work goes first.
    setImmediate(() => void drain());
  }
}

/** The stored posts of one batch, as observations; a URI held nowhere is left out. */
async function observationsOf(
  batch: ReadonlyArray<[string, Pending]>,
): Promise<{ observations: OriginObservation[]; posts: Map<string, CapturedPost> }> {
  const stored = await findPostsByFederatedObjects(batch.map(([uri]) => uri));
  const ids = [...new Set([...stored.values()].map((post) => post.id))];
  const rows =
    ids.length === 0
      ? []
      : await getDb()
          .select({
            id: posts.id,
            createdAt: posts.createdAt,
            visibility: posts.visibility,
            status: posts.status,
            boostOf: posts.repostOf,
          })
          .from(posts)
          .where(inArray(posts.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const observations = new Map<string, OriginObservation>();
  const kinds = new Map<string, CapturedPost>();
  for (const [uri, entry] of batch) {
    const postId = stored.get(uri)?.id;
    const row = postId ? byId.get(postId) : undefined;
    if (!row || !isOriginCountable(row)) continue;
    // Two transports' URIs of one post are one observation.
    const earlier = observations.get(row.id);
    observations.set(row.id, {
      postId: row.id,
      source: entry.source,
      counts: { ...earlier?.counts, ...entry.counts },
      observedAt: entry.observedAt,
      createdAt: row.createdAt,
      via: 'import',
    });
    kinds.set(row.id, entry.post);
  }
  return { observations: [...observations.values()], posts: kinds };
}

async function drain(): Promise<void> {
  try {
    while (pending.size > 0) {
      const batch = [...pending].slice(0, BATCH);
      for (const [uri] of batch) pending.delete(uri);
      try {
        const { observations, posts: kinds } = await observationsOf(batch);
        for (const { observation, result } of await recordOriginTotals(observations)) {
          countCapture(observation.source, kinds.get(observation.postId) ?? 'unknown', result);
        }
      } catch (error) {
        for (const [, entry] of batch) countCapture(entry.source, entry.post, 'failed');
        logger.warn('[OriginEngagement] capture failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    draining = false;
    for (const resolve of idle) resolve();
    idle = [];
  }
}
