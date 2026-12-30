/**
 * An audience is the author's choice about who is shown a post, not a ranking
 * lever: with the discovery-language switch OFF (`MtnConfig.feed.discoveryLanguage`),
 * `viewerLanguageSql` filters nothing, and every discovery lane must still drop
 * a post targeted away from a reader whose languages are known
 * (`discoveryLanguageSql`, `audienceWithoutLanguageFilterSql`). Real rows; the
 * switch is the only thing mocked.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@mention/shared-types', async (importOriginal) => {
  const original = await importOriginal<typeof import('@mention/shared-types')>();
  return {
    ...original,
    MtnConfig: {
      ...original.MtnConfig,
      feed: {
        ...original.MtnConfig.feed,
        discoveryLanguage: { ...original.MtnConfig.feed.discoveryLanguage, enabled: false },
      },
    },
  };
});

import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import {
  audienceWithoutLanguageFilterSql,
  discoveryLanguageSql,
  viewerLanguageSql,
} from '../mtn/feed/feedLanguage';
import { globalDiscoverySource } from '../mtn/feed/engine/sources/forYouSources';
import type { CandidatePost } from '../mtn/feed/engine/types';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope(`audience-off-${randomUUID()}`);
const AUTHOR = scope.user('author');
const HORIZON = Date.now() + 120_000;
const mine: string[] = [];

async function seed(audienceLanguages: string[] | null, offset: number): Promise<string> {
  const record = await seedPost(scope, {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    createdAt: new Date(HORIZON - offset),
    content: { variants: [{ source: 'author', text: 'una publicación', tag: 'es' }] },
    audienceLanguages,
  });
  await getDb()
    .update(posts)
    .set({ classificationLanguages: ['es'] })
    .where(eq(posts.id, record.id));
  mine.push(record.id);
  return record.id;
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  mine.splice(0);
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('with the discovery-language switch off', () => {
  it('still drops a post targeted away from a known reader', async () => {
    const untargeted = await seed(null, 0);
    const targeted = await seed(['es'], 1000);
    const viewer = { viewerBaseLanguages: ['en'], currentUserId: 'someone-else' };

    // The language filter is off: an untargeted Spanish post is not filtered.
    expect(viewerLanguageSql(['en'])).toBeUndefined();
    const rows = await getDb()
      .select({ id: posts.id })
      .from(posts)
      .where(and(inArray(posts.id, mine), discoveryLanguageSql(viewer)));
    expect(rows.map((row) => row.id)).toEqual([untargeted]);
    expect(audienceWithoutLanguageFilterSql(viewer)).toBeDefined();

    const page = await globalDiscoverySource.gather(viewer, {}, 200);
    const ids = page.map((post: CandidatePost) => String(post.id));
    expect(ids).toContain(untargeted);
    expect(ids).not.toContain(targeted);
  });
});
