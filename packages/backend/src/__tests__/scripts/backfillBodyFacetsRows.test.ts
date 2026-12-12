/**
 * `backfillBodyFacets` against real rows, and the two seams it relies on: the write path stores a body's facets with
 * it, and a direct-SQL body rewrite (the repair scripts) clears them (migration 0195's trigger).
 *
 * It sweeps EVERY rendition with NULL facets and every disagreeing `has_links`, so it runs on its own database
 * (`isolatedDatabaseFiles.ts`).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';
import type { StoredPostContent } from '@mention/shared-types';

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { postContentVariants } from '../../db/schema/postContent';
import { insertPostRecord } from '../../db/posts/postRepository';
import { backfillBodyFacets } from '../../scripts/backfillBodyFacets';

let db: Database;
const AUTHOR = 'oxy-body-facets-backfill-author';

function body(text: string): StoredPostContent {
  return { variants: [{ source: 'author', text, tag: 'en' }] };
}

async function seed(text: string): Promise<string> {
  const record = await insertPostRecord({
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: body(text),
  });
  return record.id;
}

/** The pre-0195 state: facets never computed, and `has_links` as the old `https?://` test left it. */
async function asBefore(postId: string, hasLinks: boolean): Promise<void> {
  await db
    .update(postContentVariants)
    .set({ bodyFacets: null })
    .where(eq(postContentVariants.postId, postId));
  await db.update(posts).set({ hasLinks }).where(eq(posts.id, postId));
}

async function facetsOf(postId: string) {
  const [row] = await db
    .select({ body: postContentVariants.body, facets: postContentVariants.bodyFacets })
    .from(postContentVariants)
    .where(eq(postContentVariants.postId, postId));
  return row;
}

async function hasLinksOf(ids: readonly string[]): Promise<Record<string, boolean>> {
  const rows = await db
    .select({ id: posts.id, hasLinks: posts.hasLinks })
    .from(posts)
    .where(inArray(posts.id, [...ids]));
  return Object.fromEntries(rows.map((row) => [row.id, row.hasLinks]));
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  await db.delete(posts).where(eq(posts.oxyUserId, AUTHOR));
});

afterAll(async () => {
  await closePostgres();
});

describe('the write path and the trigger', () => {
  it('stores a body with its facets, a bare domain a link, and derives has_links from them', async () => {
    const id = await seed('…Ya disponible en mention.org. #hash');
    const row = await facetsOf(id);
    expect(row.facets?.map((facet) => facet.type)).toEqual(['link', 'hashtag']);
    expect(row.facets?.[0]).toMatchObject({ url: 'https://mention.org', display: 'mention.org' });
    expect((await hasLinksOf([id]))[id]).toBe(true);
  });

  it('clears the facets when a body is rewritten without them', async () => {
    const id = await seed('see mention.org');
    await db
      .update(postContentVariants)
      .set({ body: 'nothing here' })
      .where(eq(postContentVariants.postId, id));
    expect((await facetsOf(id)).facets).toBeNull();
  });
});

describe('backfillBodyFacets', () => {
  it('counts on a dry run and writes nothing', async () => {
    const bare = await seed('Ya disponible en mention.org.');
    const none = await seed('no link here');
    await asBefore(bare, false);
    await asBefore(none, false);

    const result = await backfillBodyFacets({ dryRun: true });

    expect(result.scanned).toBeGreaterThanOrEqual(2);
    expect(result.hasLinksCandidates).toBeGreaterThanOrEqual(1);
    expect(result.bareDomainOnly).toBeGreaterThanOrEqual(1);
    expect(result.filled).toBe(0);
    expect(result.hasLinksWritten).toBe(0);
    expect((await facetsOf(bare)).facets).toBeNull();
    expect((await hasLinksOf([bare]))[bare]).toBe(false);
  });

  it('fills the facets and repairs has_links both ways, then finds nothing on a second run', async () => {
    const bare = await seed('Ya disponible en mention.org.');
    const stale = await seed('just words');
    await asBefore(bare, false);
    await asBefore(stale, true);

    const first = await backfillBodyFacets({ dryRun: false });
    expect(first.filled).toBeGreaterThanOrEqual(2);
    expect((await facetsOf(bare)).facets?.[0]).toMatchObject({
      type: 'link',
      url: 'https://mention.org',
    });
    expect((await facetsOf(stale)).facets).toEqual([]);
    expect(await hasLinksOf([bare, stale])).toEqual({ [bare]: true, [stale]: false });

    const second = await backfillBodyFacets({ dryRun: false });
    expect(second.scanned).toBe(0);
    expect(second.filled).toBe(0);
  });

  it('stops at its deadline and resumes after the last id it finished', async () => {
    const id = await seed('mention.org');
    await asBefore(id, false);

    const stopped = await backfillBodyFacets({ dryRun: false, deadline: Date.now() - 1 });
    expect(stopped.stopped).toBe(true);
    expect(stopped.scanned).toBe(0);

    const resumed = await backfillBodyFacets({ dryRun: false, afterId: stopped.resumeAfterId });
    expect(resumed.stopped).toBe(false);
    expect((await facetsOf(id)).facets).not.toBeNull();
  });
});
