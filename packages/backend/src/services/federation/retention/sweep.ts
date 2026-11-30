/**
 * What people here did, read before anything is deleted, into the holds that say
 * which unlinked parents it keeps (`./holds.ts`).
 *
 * A like, bookmark or report keeps the post it is on by itself, and a native post
 * keeps what it answers. None of them reaches further up where a reply was never
 * linked to its parent, so every one is walked up from here. An interaction-log
 * entry expires, so its post is held too.
 *
 * Each table is read once, by primary key in the order of its ids, and from then
 * on only what is new; a run asks again before every deletion. Native posts older
 * than the run are found through their partial index and the public chronology's
 * visibility and status columns, newer ones in the id range written since. No
 * statement reads all of `posts`.
 */

import { sql, type SQL } from 'drizzle-orm';
import { POST_STATUSES, POST_VISIBILITIES } from '../../../db/schema/posts';
import {
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from '../../../scripts/lib/adminScriptCursor';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { isNative, textArray } from './facts';
import { isTransientDatabaseError, type RetentionGate } from './gate';
import { holdAnswered } from './holds';
import { RETENTION_LIMITS } from './limits';
import { RETENTION_SCRIPT_NAME } from './night';
import { daysBefore, ID_SEGMENTS, type IdSegment, idFloor } from './policy';

/** Where each segment of a table's ids begins and ends (`./policy.ts`). */
const SEGMENT_BOUNDS: Record<IdSegment, { after: string; before: string }> = {
  legacy: { after: '1', before: 'g' },
  uuid: { after: '0', before: '1' },
};

interface Source {
  /** One page after `after`: each row's id, and the posts it says were touched. */
  page: (after: string, before: string, limit: number) => SQL;
  /** What touched them is not kept here: hold the posts themselves too. */
  keepThem: boolean;
}

/** The interaction records, each walked on a saved cursor. */
export const INTERACTION_SOURCES: Readonly<Record<string, Source>> = {
  likes: {
    // A like mirrored from the post's own network is nobody's here.
    page: (after, before, limit) => sql`
      select id, array[case when provenance is null then post_id end] as touched from likes
      where id > ${after} and id < ${before} order by id limit ${limit}`,
    keepThem: false,
  },
  bookmarks: {
    page: (after, before, limit) => sql`
      select id, array[post_id] as touched from bookmarks
      where id > ${after} and id < ${before} order by id limit ${limit}`,
    keepThem: false,
  },
  reports: {
    page: (after, before, limit) => sql`
      select id, array[case when reported_type in ('post', 'comment') then reported_id end] as touched
      from reports where id > ${after} and id < ${before} order by id limit ${limit}`,
    keepThem: false,
  },
  feed_interactions: {
    page: (after, before, limit) => sql`
      select id, array[post_uri] as touched from feed_interactions
      where id > ${after} and id < ${before} order by id limit ${limit}`,
    keepThem: true,
  },
};

/** Posts committed this long after their id was minted are still seen. */
const NEW_POST_MARGIN_MS = 2 * 60 * 1000;

/** What a native post answers. */
const ANSWERED = sql`array[p.parent_post_id, p.quote_of, p.repost_of]`;

/**
 * Everything native posts answer, in three reads: the published public ones from
 * their partial index, then every other visibility and status.
 */
export function nativeAnswerQueries(): SQL[] {
  const answeredWhere = (where: SQL) => sql`
    select distinct v.id from posts p
    cross join lateral unnest(${ANSWERED}) as v(id)
    where ${isNative(sql`p`)} and ${where} and v.id is not null`;
  const hidden = POST_VISIBILITIES.filter((visibility) => visibility !== 'public');
  const unpublished = POST_STATUSES.filter((status) => status !== 'published');
  return [
    answeredWhere(sql`p.visibility = 'public' and p.status = 'published'`),
    answeredWhere(sql`p.visibility = any(${textArray(hidden)})`),
    answeredWhere(sql`p.visibility = 'public' and p.status = any(${textArray(unpublished)})`),
  ];
}

export interface Sweep {
  /**
   * Read everything not read yet. With a gate, it rests and stops between pages
   * as the deletion batches do; without one it is part of a batch.
   */
  catchUp(gate?: RetentionGate): Promise<void>;
  /** Cursor writes that did not land: their pages are read again next run. */
  cursorWriteFailed(): number;
}

export function createSweep(startedAt: Date, now: () => number = Date.now): Sweep {
  const positions = new Map<string, string>();
  /** Posts already walked up from, by whether they were held themselves. */
  const walked = { held: new Set<string>(), above: new Set<string>() };
  let newPostsAfter = idFloor('uuid', daysBefore(startedAt, 1 / 24));
  let nativesRead = false;
  let cursorWriteFailed = 0;

  const hold = async (ids: readonly string[], keepThem: boolean): Promise<void> => {
    const done = keepThem ? walked.held : walked.above;
    if (done.size > RETENTION_LIMITS.sweep.rememberedPosts) done.clear();
    const fresh = [...new Set(ids)].filter((id) => !done.has(id));
    await holdAnswered(fresh, { keepThem });
    for (const id of fresh) done.add(id);
  };

  const rows = <Row extends Record<string, unknown>>(query: SQL, timeoutMs: number) =>
    withStatementTimeout(timeoutMs, (tx) => tx.execute<Row>(query));

  /** One page of one source. Returns whether there may be more. */
  const readPage = async (name: string, source: Source, segment: IdSegment): Promise<boolean> => {
    const scope = `sweep:${name}:${segment}`;
    const bounds = SEGMENT_BOUNDS[segment];
    const after =
      positions.get(scope) ??
      (await readAdminScriptCursor(RETENTION_SCRIPT_NAME, scope))?.cursor ??
      bounds.after;
    const limit = RETENTION_LIMITS.sweep.pageSize;
    const page = await rows<{ id: string; touched: Array<string | null> }>(
      source.page(after, bounds.before, limit),
      RETENTION_LIMITS.statementTimeoutMs,
    );
    if (page.length === 0) {
      positions.set(scope, after);
      return false;
    }
    await hold(
      page.flatMap((row) => row.touched.flatMap((id) => id ?? [])),
      source.keepThem,
    );
    const last = page[page.length - 1].id;
    // The newest records are read again: one minted earlier may commit later.
    const floor = idFloor(segment, new Date(now() - RETENTION_LIMITS.sweep.marginMs));
    const full = page.length === limit;
    const next = segment === 'uuid' && last > floor ? floor : last;
    // Within a run a full page goes on from its end; the saved cursor holds back.
    positions.set(scope, full ? last : next);
    const saved = await recordAdminScriptCursor(RETENTION_SCRIPT_NAME, scope, {
      cursor: next > after ? next : after,
      scanned: page.length,
      completed: false,
    });
    if (!saved) cursorWriteFailed += 1;
    return full;
  };

  const readNewPosts = async (): Promise<boolean> => {
    const limit = RETENTION_LIMITS.sweep.pageSize;
    const page = await rows<{ id: string; touched: Array<string | null> }>(
      sql`select p.id, case when ${isNative(sql`p`)} then ${ANSWERED} else '{}'::text[] end as touched
        from posts p where p.id > ${newPostsAfter} and p.id < '1' order by p.id limit ${limit}`,
      RETENTION_LIMITS.statementTimeoutMs,
    );
    if (page.length === 0) return false;
    await hold(
      page.flatMap((row) => row.touched.flatMap((id) => id ?? [])),
      false,
    );
    const last = page[page.length - 1].id;
    const full = page.length === limit;
    const floor = idFloor('uuid', new Date(now() - NEW_POST_MARGIN_MS));
    const next = !full && last > floor ? floor : last;
    if (next > newPostsAfter) newPostsAfter = next;
    return full;
  };

  const readNatives = async (): Promise<boolean> => {
    for (const query of nativeAnswerQueries()) {
      const answered = await rows<{ id: string }>(query, RETENTION_LIMITS.deleteStatementTimeoutMs);
      await hold(
        answered.map((row) => row.id),
        false,
      );
    }
    nativesRead = true;
    return false;
  };

  /** Read a source to its end, resting between pages and retrying a failed one. */
  const drain = async (read: () => Promise<boolean>, gate?: RetentionGate): Promise<void> => {
    for (let more = true; more; ) {
      if (!gate) {
        more = await read();
        continue;
      }
      try {
        more = await read();
      } catch (error) {
        if (!isTransientDatabaseError(error)) throw error;
        gate.failed();
      }
      // The gate stops a run whose pages keep failing.
      if (more) await gate.beforeBatch();
    }
  };

  return {
    async catchUp(gate) {
      for (const [name, source] of Object.entries(INTERACTION_SOURCES)) {
        for (const segment of ID_SEGMENTS) {
          await drain(() => readPage(name, source, segment), gate);
        }
      }
      if (!nativesRead) await drain(readNatives, gate);
      await drain(readNewPosts, gate);
    },
    cursorWriteFailed: () => cursorWriteFailed,
  };
}
