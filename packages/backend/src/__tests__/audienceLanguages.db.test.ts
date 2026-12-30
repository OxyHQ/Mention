/**
 * Post audience languages (`posts.audience_languages`, `mtn/feed/feedLanguage.ts`) against real
 * rows: the SQL predicates, the `post_engagement_ranks` trigger and both engagement reads, the
 * feed sources that take the gate inside their LIMIT, search, and the repository round trip a
 * draft or a scheduled post rides through. Every query is scoped to this file's own posts.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { PostType } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { postEngagementRanks, posts } from '../db/schema/posts';
import { loadPostRecord, updatePostRecord } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import {
  forgetPositiveRuns,
  selectPostsByEngagementRank,
  setEngagementRankTableLanesForTests,
} from '../db/posts/engagementRankScan';
import { findReferencesOutsideAudience } from '../db/posts/audienceReferences';
import { audienceSql, readableInLanguagesSql, viewerLanguageSql } from '../mtn/feed/feedLanguage';
import { followingSource, globalDiscoverySource } from '../mtn/feed/engine/sources/forYouSources';
import { authoredSource, keywordsSource } from '../mtn/feed/engine/sources/userSources';
import { findPostSearchPage } from '../services/search/postSearch';
import type { CandidatePost } from '../mtn/feed/engine/types';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope(`audience-${randomUUID()}`);
const AUTHOR = scope.user('author');
const OTHER = scope.user('other');
const VIEWER = scope.user('viewer');
const TAG = `aud${randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** Every fixture leads the corpus in `created_at`, so the lanes reach them first. */
const HORIZON = Date.now() + 120_000;
const at = (offsetMs: number) => new Date(HORIZON + offsetMs);

const mine: string[] = [];

/** One post, with the languages its caption is written in and translated into. */
async function seed(
  overrides: Partial<PostRecordInput> & {
    written?: string[];
    translated?: string[] | null;
    likes?: number;
  } = {},
): Promise<string> {
  const { written = ['es'], translated = null, likes, ...input } = overrides;
  const record = await seedPost(scope, {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: input.oxyUserId ?? AUTHOR, role: 'owner', status: 'accepted' }],
    hashtags: [TAG],
    createdAt: at(-mine.length * 1000),
    content: { variants: [{ source: 'author', text: `una publicación ${TAG}`, tag: 'es' }] },
    ...input,
  });
  await getDb()
    .update(posts)
    .set({
      classificationLanguages: written,
      translatedLanguages: translated,
      ...(likes ? { statsLikesCount: likes } : {}),
    })
    .where(eq(posts.id, record.id));
  mine.push(record.id);
  return record.id;
}

async function idsWhere(where: SQL | undefined): Promise<string[]> {
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(and(inArray(posts.id, mine), where));
  return rows.map((row) => row.id).sort();
}

const sorted = (ids: string[]) => [...ids].sort();
const idsOf = (page: CandidatePost[]) =>
  page.map((post) => String(post.id)).filter((id) => mine.includes(id));

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  mine.splice(0);
  setEngagementRankTableLanesForTests(null);
  forgetPositiveRuns();
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the reader-language predicate over posts', () => {
  it('replaces the text-language test for a targeted post, and translations never bypass it', async () => {
    const untranslated = await seed({ written: ['es'] });
    const translated = await seed({ written: ['es'], translated: ['en'] });
    const targetedEs = await seed({
      written: ['es'],
      translated: ['en'],
      audienceLanguages: ['es'],
    });
    const wordless = await seed({ written: ['es'], audienceLanguages: ['zxx'] });
    const everyone = await seed({ written: ['es'], audienceLanguages: ['und'] });
    const targetedFr = await seed({ written: ['en'], audienceLanguages: ['fr'] });

    // English: a translation admits an untargeted post, never a targeted one; zxx/und admit anyone.
    expect(await idsWhere(readableInLanguagesSql(['en']))).toEqual(
      sorted([translated, wordless, everyone]),
    );
    expect(await idsWhere(readableInLanguagesSql(['es']))).toEqual(
      sorted([untranslated, translated, targetedEs, wordless, everyone]),
    );
    expect(await idsWhere(readableInLanguagesSql(['fr']))).toEqual(
      sorted([targetedFr, wordless, everyone]),
    );
    // An unknown reader is filtered by nothing.
    expect(viewerLanguageSql(undefined)).toBeUndefined();
    expect(audienceSql({ viewerBaseLanguages: [] })).toBeUndefined();
  });

  it('the chosen-lane gate drops only targeted posts outside the audience, never the reader own', async () => {
    const untargeted = await seed({ written: ['ja'] });
    const targetedEs = await seed({ audienceLanguages: ['es'] });
    const wordless = await seed({ audienceLanguages: ['zxx'] });
    const own = await seed({ oxyUserId: VIEWER, audienceLanguages: ['es'] });

    expect(
      await idsWhere(audienceSql({ viewerBaseLanguages: ['en'], currentUserId: VIEWER })),
    ).toEqual(sorted([untargeted, wordless, own]));
    expect(await idsWhere(audienceSql({ viewerBaseLanguages: ['es'] }))).toEqual(
      sorted([untargeted, targetedEs, wordless, own]),
    );
    void targetedEs;
  });

  it('hides a repost or a quote of a post targeted away from the reader', async () => {
    const targetedEs = await seed({ audienceLanguages: ['es'] });
    const open = await seed({ written: ['en'] });
    const reposted = await seed({
      oxyUserId: OTHER,
      type: PostType.REPOST,
      boostOf: targetedEs,
      content: { variants: [] },
    });
    const quoted = await seed({ oxyUserId: OTHER, written: ['en'], quoteOf: targetedEs });
    const repostOfOpen = await seed({
      oxyUserId: OTHER,
      type: PostType.REPOST,
      boostOf: open,
      content: { variants: [] },
    });

    const english = await idsWhere(audienceSql({ viewerBaseLanguages: ['en'] }));
    expect(english).toContain(repostOfOpen);
    expect(english).not.toContain(reposted);
    expect(english).not.toContain(quoted);
    // Discovery states the same reference rule beside the language test.
    const discovery = await idsWhere(viewerLanguageSql(['en']));
    expect(discovery).not.toContain(quoted);

    // The engine's lookup: only the targeted original comes back, and not for its author.
    expect([
      ...(await findReferencesOutsideAudience([targetedEs, open], { viewerBaseLanguages: ['en'] })),
    ]).toEqual([targetedEs]);
    expect(
      (
        await findReferencesOutsideAudience([targetedEs], {
          viewerBaseLanguages: ['en'],
          currentUserId: AUTHOR,
        })
      ).size,
    ).toBe(0);
    expect((await findReferencesOutsideAudience([targetedEs], {})).size).toBe(0);
  });
});

describe('post_engagement_ranks', () => {
  async function rankLanguages(id: string): Promise<string[] | undefined> {
    const [row] = await getDb()
      .select({ languages: postEngagementRanks.languages })
      .from(postEngagementRanks)
      .where(eq(postEngagementRanks.postId, id));
    return row?.languages;
  }

  it('stores the audience instead of the text languages, and follows a retarget', async () => {
    const untargeted = await seed({ written: ['es'], translated: ['en'], likes: 3 });
    const targeted = await seed({ written: ['es'], translated: ['en'], likes: 3 });
    await updatePostRecord(targeted, { audienceLanguages: ['es'] });
    const wordless = await seed({ likes: 3 });
    await updatePostRecord(wordless, { audienceLanguages: ['zxx', 'es'] });

    expect(await rankLanguages(untargeted)).toEqual(['es', 'en']);
    expect(await rankLanguages(targeted)).toEqual(['es']);
    expect(await rankLanguages(wordless)).toEqual(['*']);

    await updatePostRecord(targeted, { audienceLanguages: null });
    expect(await rankLanguages(targeted)).toEqual(['es', 'en']);
  });

  it.each(['single', 'banded'] as const)(
    'the %s read admits exactly what the posts predicate does',
    async (read) => {
      setEngagementRankTableLanesForTests(read === 'banded' ? ['popular'] : []);
      const translated = await seed({ written: ['es'], translated: ['en'], likes: 5 });
      const targetedEs = await seed({ written: ['es'], translated: ['en'], likes: 9 });
      await updatePostRecord(targetedEs, { audienceLanguages: ['es'] });
      const wordless = await seed({ written: ['es'], likes: 7 });
      await updatePostRecord(wordless, { audienceLanguages: ['zxx'] });
      const quote = await seed({ written: ['en'], quoteOf: targetedEs, likes: 8 });
      const unranked = await seed({ written: ['en'] });

      const rows = await selectPostsByEngagementRank({
        lane: 'popular',
        where: and(
          inArray(posts.id, mine),
          eq(posts.visibility, 'public'),
          eq(posts.status, 'published'),
        ) as SQL,
        languages: ['en'],
        tiebreak: 'createdAt',
        limit: 20,
      });
      expect(rows.map((row) => row.id)).toEqual([wordless, translated, unranked]);
      void quote;
    },
  );
});

describe('the author exception on discovery lanes', () => {
  it('admits the reader own TARGETED post, and leaves their untargeted posts to the language rule', async () => {
    const ownTargeted = await seed({
      oxyUserId: VIEWER,
      written: ['es'],
      audienceLanguages: ['es'],
    });
    const ownUntargeted = await seed({ oxyUserId: VIEWER, written: ['es'] });
    const othersTargeted = await seed({ written: ['es'], audienceLanguages: ['es'] });

    const forViewer = await idsWhere(viewerLanguageSql(['en'], VIEWER));
    expect(forViewer).toContain(ownTargeted);
    expect(forViewer).not.toContain(ownUntargeted);
    expect(forViewer).not.toContain(othersTargeted);
    // Without a reader (the shared windows, the engagement scans) no exception.
    expect(await idsWhere(readableInLanguagesSql(['en']))).not.toContain(ownTargeted);
  });
});

describe('feed sources take the gate inside their LIMIT', () => {
  it('Following, keywords and discovery drop out-of-audience posts; the profile keeps them', async () => {
    const open = await seed({ written: ['en'] });
    const targetedEs = await seed({ audienceLanguages: ['es'] });
    const wordless = await seed({ audienceLanguages: ['zxx'] });
    const own = await seed({ oxyUserId: VIEWER, audienceLanguages: ['es'] });
    const ctx = { currentUserId: VIEWER, followingIds: [AUTHOR], viewerBaseLanguages: ['en'] };

    const following = await followingSource.gather(ctx, { timeline: true }, 31);
    expect(sorted(idsOf(following))).toEqual(sorted([open, wordless, own]));

    const keywords = await keywordsSource.gather(ctx, { hashtags: [TAG] }, 31);
    expect(sorted(idsOf(keywords))).toEqual(sorted([open, wordless, own]));

    const discovery = await globalDiscoverySource.gather(ctx, {}, 200);
    expect(idsOf(discovery)).not.toContain(targetedEs);
    expect(idsOf(discovery)).toContain(wordless);
    // The author always sees their own targeted post, in discovery too.
    expect(idsOf(discovery)).toContain(own);

    // A profile is opened on purpose: every post stays on it.
    const profile = await authoredSource.gather(ctx, { authorId: AUTHOR }, 31);
    expect(idsOf(profile)).toContain(targetedEs);

    // A Spanish reader sees the targeted post in the chosen lane.
    const spanish = await followingSource.gather(
      { ...ctx, viewerBaseLanguages: ['es'] },
      { timeline: true },
      31,
    );
    expect(idsOf(spanish)).toContain(targetedEs);
  });

  it('search drops a post outside the audience, and keeps it for a reader of unknown languages', async () => {
    const open = await seed({ written: ['en'] });
    const targetedEs = await seed({ audienceLanguages: ['es'] });
    const english = await findPostSearchPage(
      and(inArray(posts.id, mine), audienceSql({ viewerBaseLanguages: ['en'] })),
      20,
    );
    expect(english.map((post) => post.id)).toEqual([open]);
    const unknown = await findPostSearchPage(and(inArray(posts.id, mine), audienceSql({})), 20);
    expect(sorted(unknown.map((post) => post.id))).toEqual(sorted([open, targetedEs]));
  });
});

describe('the repository round trip', () => {
  it('keeps a draft or scheduled post audience through publishing, and clears it on null', async () => {
    const draft = await seed({ status: 'draft', audienceLanguages: ['es', 'zxx'] });
    expect((await loadPostRecord(draft))?.audienceLanguages).toEqual(['es', 'zxx']);

    await updatePostRecord(draft, { status: 'published' });
    expect((await loadPostRecord(draft))?.audienceLanguages).toEqual(['es', 'zxx']);

    await updatePostRecord(draft, { audienceLanguages: null });
    expect((await loadPostRecord(draft))?.audienceLanguages).toBeNull();

    const untargeted = await seed();
    expect((await loadPostRecord(untargeted))?.audienceLanguages).toBeNull();
  });
});
