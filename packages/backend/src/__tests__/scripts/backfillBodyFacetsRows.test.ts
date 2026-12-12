/**
 * `backfillBodyFacets` against real rows, and the seam it relies on: every body is written with its facets, by the
 * repository and by a repair script alike (`variantBodyColumns`).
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
import { variantBodyColumns } from '../../db/posts/variantBody';
import { backfillBodyFacets, bodyFacetsDryRunConcern } from '../../scripts/backfillBodyFacets';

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

describe('the one write path', () => {
  it('stores a body with its facets, a bare domain a link, and derives has_links from them', async () => {
    const id = await seed('…Ya disponible en mention.org. #hash');
    const row = await facetsOf(id);
    expect(row.facets?.map((facet) => facet.type)).toEqual(['link', 'hashtag']);
    expect(row.facets?.[0]).toMatchObject({ url: 'https://mention.org', display: 'mention.org' });
    expect((await hasLinksOf([id]))[id]).toBe(true);
  });

  it('stores the facets of a body a repair script rewrites, through the one write path', async () => {
    const id = await seed('nothing here');
    await db
      .update(postContentVariants)
      .set(variantBodyColumns('now see mention.org'))
      .where(eq(postContentVariants.postId, id));
    expect((await facetsOf(id)).facets?.[0]).toMatchObject({
      type: 'link',
      url: 'https://mention.org',
    });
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

  it('tells an expected has_links loss (a mention kept as its source link) from a missed link', async () => {
    const mention = await seed('[@@alice@example.social](https://example.social/@alice) hi');
    const missed = await seed('see HTTP:/broken but https://example.test/a was here');
    await asBefore(mention, true);
    await asBefore(missed, false);

    const preview = await backfillBodyFacets({ dryRun: true, postIds: [mention, missed] });
    expect(preview.hasLinksToFalse).toBe(1);
    expect(preview.toFalseUnexplained).toBe(0);
    expect(bodyFacetsDryRunConcern(preview)).toBeNull();
    expect(
      bodyFacetsDryRunConcern({ ...preview, scanned: 1000, toFalseUnexplained: 101 }),
    ).toContain('101 posts would lose has_links');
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
