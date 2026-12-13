/**
 * Reads the account history the image-farm rule judges (`../imageHistory.ts`),
 * on demand.
 *
 * Read a batch of uncached authors per statement, each author's read bounded by
 * `historyScanLimit` rows off `posts_owner_chrono_idx`, under its own statement
 * budget; the counts are cached in Redis with a short in-process
 * copy in front, so an outage of the shared cache does not turn every page into a
 * history read.
 *
 * With `QUALITY_STORE` on, each reading also becomes the account's note
 * (`./accountNoteStore.ts`); under `enforce` a fresh note is used instead of
 * reading the posts.
 */

import { MtnConfig } from '@mention/shared-types';
import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { config as runtimeConfig } from '../../../config';
import { createCache } from '../../../utils/cache';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { textWeight, textHistoryWeight } from '../textQuality';
import { assessAccount } from '../accountNote';
import { addToImageHistory, type AuthorImageHistory } from '../imageHistory';
import { SHAPE_BODY_LIMIT, type PostShape } from '../postShape';
import {
  accountNoteWriter,
  findStoredHistories,
  resetStoredNoteReads,
  writeAccountReadings,
} from './accountNoteStore';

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
  resetStoredNoteReads();
}

interface HistoryRow extends Record<string, unknown> {
  authorId: string;
  body: string | null;
  title: string | null;
  structured: boolean;
  hasImage: boolean;
  hasVideo: boolean;
}

/** Each author's recent original public posts, newest first. Every author is a key. */
async function readRecentOriginals(authorIds: string[]): Promise<Map<string, PostShape[]>> {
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

  const originals = new Map<string, PostShape[]>(authorIds.map((authorId) => [authorId, []]));
  for (const row of rows) {
    originals.get(row.authorId)?.push({
      body: row.body ?? '',
      title: row.title ?? undefined,
      structured: row.structured,
      hasImage: row.hasImage,
      hasVideo: row.hasVideo,
    });
  }
  return originals;
}

// Keep a single extra counter with the cached sample. Never persist
// text assessments as moderation verdicts or account notes.
function withTextHistory(history: AuthorImageHistory, originals: readonly PostShape[]) {
  let noisy = 0;
  for (const post of originals) if (textWeight(post) < 1) noisy++;
  return noisy ? { ...history, noisyTexts: noisy } : history;
}

/** Cheap reuse in recommendations. A miss never starts a history query. */
export function cachedTextWeight(authorId: string): number {
  return textHistoryWeight(local.get(authorId));
}

function historyOf(originals: readonly PostShape[]): AuthorImageHistory {
  const history: AuthorImageHistory = { sample: 0, shortCaptionImages: 0 };
  for (const post of originals) addToImageHistory(history, post);
  return withTextHistory(history, originals);
}

const historyPart = (
  { sample, shortCaptionImages }: AuthorImageHistory,
  originals: readonly PostShape[],
): AuthorImageHistory =>
  withTextHistory(
    {
      sample,
      shortCaptionImages,
    },
    originals,
  );

function readingsOf(originals: ReadonlyMap<string, PostShape[]>) {
  const readAt = new Date();
  return new Map(
    [...originals].map(([authorId, posts]) => [authorId, { ...assessAccount(posts), readAt }]),
  );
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

async function remember(histories: ReadonlyMap<string, AuthorImageHistory>): Promise<void> {
  const full: Array<readonly [string, AuthorImageHistory]> = [];
  const short: Array<readonly [string, AuthorImageHistory]> = [];
  for (const [authorId, history] of histories) {
    local.set(authorId, history);
    (history.sample < config.minSample ? short : full).push([KEY_PREFIX + authorId, history]);
  }
  await Promise.all([
    cache.setMany(full),
    cache.setMany(short, { ttlSeconds: config.shortSampleCacheTtlSeconds }),
  ]);
}

async function readAndRemember(authorIds: string[]): Promise<void> {
  const rest = (error: unknown): never => {
    restUntil = Date.now() + config.restAfterFailureMs;
    throw error;
  };
  // Never rejects, and never rests the post read below.
  const stored = await findStoredHistories(authorIds);
  const unread = authorIds.filter((authorId) => !stored.has(authorId));
  const originals =
    unread.length > 0
      ? await readRecentOriginals(unread).catch(rest)
      : new Map<string, PostShape[]>();

  const histories = new Map(stored);
  if (runtimeConfig.quality.store === 'off') {
    for (const [authorId, posts] of originals) histories.set(authorId, historyOf(posts));
  } else {
    for (const [authorId, reading] of readingsOf(originals)) {
      histories.set(authorId, historyPart(reading, originals.get(authorId) ?? []));
      accountNoteWriter.offer(authorId, reading);
    }
    metrics.incrementCounter('quality_account_history_total', stored.size, { source: 'note' });
    metrics.incrementCounter('quality_account_history_total', originals.size, { source: 'posts' });
  }
  await remember(histories);
}

/**
 * Read these accounts' posts again whatever is cached or held, and write their
 * notes now: the quiet-hours review (`./accountReviewJob.ts`). Returns the rows
 * written. Rejects when the read or the write fails.
 */
export async function refreshAccountNotes(authorIds: readonly string[]): Promise<number> {
  const originals = await readRecentOriginals([...authorIds]);
  const readings = readingsOf(originals);
  await remember(
    new Map(
      [...readings].map(([id, reading]) => [id, historyPart(reading, originals.get(id) ?? [])]),
    ),
  );
  return (await writeAccountReadings(readings, 'review')).written;
}
