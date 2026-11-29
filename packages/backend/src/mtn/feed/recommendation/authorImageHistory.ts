/**
 * How much of an account's recent output is short-captioned images: the
 * account-level half of the image-farm rule, and what keeps an artist who also
 * writes from being judged by one wordless picture.
 *
 * Read a batch of uncached authors per statement, each author's read bounded by
 * `historyScanLimit` rows off `posts_owner_chrono_idx`, under its own statement
 * budget; the two counts are cached in Redis with a short in-process
 * copy in front, so an outage of the shared cache does not turn every page into a
 * history read.
 */

import { MtnConfig } from '@mention/shared-types';
import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { createCache } from '../../../utils/cache';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { isShortCaptionImage, SHAPE_BODY_LIMIT } from './postShape';

export interface AuthorImageHistory {
  /** Recent original posts looked at. */
  sample: number;
  /** How many of them are short-captioned images. */
  shortCaptionImages: number;
}

const config = MtnConfig.feed.recommendationQuality.imageFarm;

/** Bump the version when the shape rule or the sample changes meaning. */
const KEY_PREFIX = 'recoimagehistory:v1:';

const cache = createCache({ name: 'AuthorImageHistory', ttlSeconds: config.cacheTtlSeconds });
const local = new LocalTtlCache<AuthorImageHistory>({ ttlMs: 60_000, maxEntries: 5_000 });

/** Reads in flight by author, so concurrent pages share one. */
const flights = new Map<string, Promise<void>>();
/** Until when a failed read keeps this task from reading again. */
let restUntil = 0;

/** Tests only: forget the in-process copies of these authors, and any rest. */
export function forgetAuthorImageHistory(authorIds: readonly string[]): void {
  for (const authorId of authorIds) local.delete(authorId);
  restUntil = 0;
}

/** Whether this history makes the account an image farm. Unknown is never one. */
export function isImageFarmHistory(history: AuthorImageHistory | undefined): boolean {
  if (!history || history.sample < config.minSample) return false;
  return history.shortCaptionImages / history.sample >= config.minShare;
}

interface HistoryRow extends Record<string, unknown> {
  authorId: string;
  body: string | null;
  title: string | null;
  structured: boolean;
  hasImage: boolean;
  hasVideo: boolean;
}

async function readHistories(authorIds: string[]): Promise<Map<string, AuthorImageHistory>> {
  const rows = await withStatementTimeout(config.queryTimeoutMs, (tx) =>
    tx.execute<HistoryRow>(sql`
      select
        author.id as "authorId",
        left(variant.body, ${sql.raw(String(SHAPE_BODY_LIMIT + 1))}) as "body",
        sample.content_title as "title",
        (sample.content_poll_id is not null
          or sample.content_article_id is not null
          or sample.content_article_title is not null
          or sample.content_event_id is not null
          or sample.content_room_id is not null
          or sample.content_podcast_syra_id is not null) as "structured",
        exists (
          select 1 from post_media media
          where media.post_id = sample.id and media.type = 'image'
        ) as "hasImage",
        (sample.type = 'video' or exists (
          select 1 from post_media media
          where media.post_id = sample.id and media.type <> 'image'
        )) as "hasVideo"
      from unnest(${sql.param(authorIds)}::text[]) as author(id)
      cross join lateral (
        select recent.*
        from (
          select
            post.id, post.type, post.is_reply, post.repost_of, post.created_at,
            post.content_title, post.content_poll_id, post.content_article_id,
            post.content_article_title, post.content_event_id, post.content_room_id,
            post.content_podcast_syra_id
          from posts post
          where post.oxy_user_id = author.id
            and post.visibility = 'public'
            and post.status = 'published'
          order by post.created_at desc nulls last, post.id desc nulls last
          limit ${config.historyScanLimit}
        ) recent
        where not recent.is_reply and recent.repost_of is null
        order by recent.created_at desc, recent.id desc
        limit ${config.sampleSize}
      ) sample
      left join post_content_variants variant
        on variant.post_id = sample.id and variant.position = 0
    `),
  );

  const histories = new Map<string, AuthorImageHistory>(
    authorIds.map((authorId) => [authorId, { sample: 0, shortCaptionImages: 0 }]),
  );
  for (const row of rows) {
    const history = histories.get(row.authorId);
    if (!history) continue;
    history.sample += 1;
    const shaped = isShortCaptionImage({
      body: row.body ?? '',
      title: row.title ?? undefined,
      structured: row.structured,
      hasImage: row.hasImage,
      hasVideo: row.hasVideo,
    });
    if (shaped) history.shortCaptionImages += 1;
  }
  return histories;
}

/**
 * Histories for these authors, written into `result` as they become known — so a
 * caller that stops waiting still has what had arrived. An author missing from it
 * is UNKNOWN and the caller keeps their post. A failed read rejects, so the caller
 * can count it.
 */
export async function loadAuthorImageHistories(
  authorIds: readonly string[],
  result: Map<string, AuthorImageHistory> = new Map(),
): Promise<Map<string, AuthorImageHistory>> {
  const remote: string[] = [];
  for (const authorId of new Set(authorIds)) {
    const hit = local.get(authorId);
    if (hit) result.set(authorId, hit);
    else remote.push(authorId);
  }
  if (remote.length === 0) return result;

  const cached = await cache.getMany<AuthorImageHistory>(remote.map((id) => KEY_PREFIX + id));
  const misses: string[] = [];
  remote.forEach((authorId, index) => {
    const hit = cached[index];
    if (!hit) {
      misses.push(authorId);
      return;
    }
    result.set(authorId, hit);
    local.set(authorId, hit);
  });
  if (misses.length > 0) await readMisses(misses, result);
  return result;
}

/**
 * Join the reads already in flight and run the rest one batch after another: one
 * connection per caller, and a failed batch stops the ones queued behind it.
 */
async function readMisses(
  authorIds: readonly string[],
  result: Map<string, AuthorImageHistory>,
): Promise<void> {
  const take = (ids: readonly string[]) => {
    for (const authorId of ids) {
      const history = local.get(authorId);
      if (history) result.set(authorId, history);
    }
  };
  const unclaimed = authorIds.filter((authorId) => !flights.has(authorId));
  // Refused BEFORE any promise is derived from a flight: one left unawaited by a
  // throw would be an unhandled rejection when that flight failed.
  if (unclaimed.length > 0 && Date.now() < restUntil) {
    throw new Error('Author image history is resting after a failed read');
  }

  const waits = authorIds.flatMap((authorId) => {
    const flight = flights.get(authorId);
    return flight ? [flight.then(() => take([authorId]))] : [];
  });
  let previous = Promise.resolve();
  for (const batch of chunk(
    unclaimed.slice(0, config.maxAuthorsPerRead),
    config.authorsPerStatement,
  )) {
    const flight = previous.then(() => readAndRemember(batch));
    previous = flight;
    for (const authorId of batch) flights.set(authorId, flight);
    const release = () => {
      for (const authorId of batch) flights.delete(authorId);
    };
    void flight.then(release, release);
    waits.push(flight.then(() => take(batch)));
  }
  await Promise.all(waits);
}

async function readAndRemember(authorIds: string[]): Promise<void> {
  const computed = await readHistories(authorIds).catch((error: unknown) => {
    restUntil = Date.now() + config.restAfterFailureMs;
    throw error;
  });
  const full: Array<readonly [string, AuthorImageHistory]> = [];
  const short: Array<readonly [string, AuthorImageHistory]> = [];
  for (const [authorId, history] of computed) {
    local.set(authorId, history);
    (history.sample < config.minSample ? short : full).push([KEY_PREFIX + authorId, history]);
  }
  await Promise.all([
    cache.setMany(full),
    cache.setMany(short, { ttlSeconds: config.shortSampleCacheTtlSeconds }),
  ]);
}
