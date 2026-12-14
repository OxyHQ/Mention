import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostType, PostVisibility } from '@mention/shared-types';
import { eq } from 'drizzle-orm';
import { posts } from '../../db/schema/posts';

/**
 * The profile-design post counts, against REAL ROWS.
 *
 * The previous version stubbed `Post.countDocuments` and asserted the three
 * FILTER OBJECTS the route passed. That could not distinguish a correct
 * predicate from one matching nothing (every count reads zero, which looks like
 * a new account) — and it could not have caught the change that actually
 * mattered here: the reply/root split now reads the STORED `is_reply`
 * discriminator instead of `parent_post_id IS NULL`, because `ON DELETE SET
 * NULL` clears a parent link without making the reply a root post.
 *
 * The three guarantees, each failing in its own direction: a root counts once as
 * a post and never as a reply, a boost counts as a boost, and nothing private or
 * unpublished is counted at all.
 */
const { findOne, byUsername, mockCanView } = vi.hoisted(() => ({
  findOne: vi.fn(),
  byUsername: vi.fn(),
  mockCanView: vi.fn(),
}));

// Keep the runtime-client seam deterministic while importing the route in
// isolation. No live Oxy client should be constructed by this unit test.
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: async () => ({ username: 'author' }), byUsername },
  }),
}));

// Mock privacyHelpers directly: this route test only needs the visibility
// contract, not the helper's Oxy graph dependencies. The two exports the route
// uses are reproduced faithfully; the gate resolves to "visible" so the counts
// below are what the assertions are actually about. The gate's own behaviour is
// covered by `profileDesignVisibilityParity.test.ts`.
vi.mock('../../utils/privacyHelpers', () => ({
  ProfileVisibility: {
    PUBLIC: 'public',
    PRIVATE: 'private',
    FOLLOWERS_ONLY: 'followers_only',
  },
  canViewProfileDesign: mockCanView,
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import type { PostRecordInput } from '../../db/posts/postRecord';
import {
  deleteActorsByUris,
  setActorOxyUserId,
  upsertActor,
} from '../../db/federation/actorRepository';
import profileDesignRoutes from '../../routes/profileDesign';
import { accountErasures } from '../../db/schema/accountErasures';
import { recordAccountErasureRequest } from '../../db/accountErasures/accountErasureRepository';
import { stories, storyHighlights } from '../../db/schema/stories';
import { insertHighlight } from '../../db/stories/highlightRepository';
import { userSettings } from '../../db/schema/userProfile';
import { updateUserSettings } from '../../db/userProfile/userSettingsRepository';

const app = express();
app.use('/profile/design', profileDesignRoutes);

const AUTHOR = 'user-1';
const OTHER = 'user-2';
const created: string[] = [];

async function seed(overrides: Partial<PostRecordInput> = {}): Promise<string> {
  const owner = overrides.oxyUserId ?? AUTHOR;
  const record = await insertPostRecord({
    oxyUserId: owner,
    authorship: [{ oxyUserId: owner as string, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'hello', tag: 'en' }] },
    ...overrides,
  });
  created.push(record.id);
  return record.id;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  mockCanView.mockResolvedValue(true);
  byUsername.mockResolvedValue({ reputationTotal: 0 });
  findOne.mockReturnValue({ lean: vi.fn().mockResolvedValue(null) });
});

afterEach(async () => {
  for (const id of created.splice(0).reverse()) {
    await deletePostRecord(id, undefined);
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('profile design public counts', () => {
  it('counts a collapsed cross-post once while retaining both source records', async () => {
    await seed();
    const sibling = await seed();
    await getDb().update(posts).set({ crosspostCollapsed: true }).where(eq(posts.id, sibling));
    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(response.body.data.postsCount).toBe(1);
    expect(
      await getDb().select({ id: posts.id }).from(posts).where(eq(posts.id, sibling)),
    ).toHaveLength(1);
  });

  it('counts only published public posts, boosts, and replies of THIS author', async () => {
    const root = await seed();
    await seed({ parentPostId: root });
    await seed({ type: PostType.REPOST, boostOf: root, content: {} });
    // Excluded: not public, not published, or not this author.
    await seed({ visibility: PostVisibility.PRIVATE });
    await seed({ status: 'draft' });
    await seed({ oxyUserId: OTHER });

    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);

    // The root and the boost are both non-replies; the reply is counted once.
    expect(response.body.data.postsCount).toBe(2);
    expect(response.body.data.boostsCount).toBe(1);
    expect(response.body.data.repliesCount).toBe(1);
  });

  it('counts an ORPHANED reply as a reply, not as a top-level post', async () => {
    const parent = await seed();
    const reply = await seed({ parentPostId: parent });

    // Deleting the parent fires `ON DELETE SET NULL`, so the reply's parent link
    // is gone while `is_reply` stays true. A count keyed on `parent_post_id IS
    // NULL` would now report this reply as one of the author's top-level posts.
    await deletePostRecord(parent, undefined);
    created.splice(created.indexOf(parent), 1);

    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);

    expect(response.body.data.postsCount).toBe(0);
    expect(response.body.data.repliesCount).toBe(1);
    expect(created).toContain(reply);
  });
});

describe('profile design highlights hint', () => {
  afterEach(async () => {
    await getDb().delete(storyHighlights).where(eq(storyHighlights.oxyUserId, AUTHOR));
    await getDb().delete(stories).where(eq(stories.oxyUserId, AUTHOR));
  });

  it('says how many highlights the account keeps, and nothing when it keeps none', async () => {
    const none = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(none.body.data.highlightsCount).toBeUndefined();

    const [story] = await getDb()
      .insert(stories)
      .values({ oxyUserId: AUTHOR, kind: 'text', text: 'hi', expiresAt: new Date() })
      .returning({ id: stories.id });
    for (const title of ['One', 'Two']) {
      await insertHighlight({ oxyUserId: AUTHOR, title, coverStoryId: null, coverMediaId: null }, [
        story.id,
      ]);
    }
    const two = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(two.body.data.highlightsCount).toBe(2);

    // A reader the profile is closed to learns nothing of them.
    mockCanView.mockResolvedValue(false);
    const closed = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(closed.body.data.highlightsCount).toBeUndefined();
  });

  it('tells the owner alone whether they have a story to make a highlight from, one that came down included', async () => {
    const as = (reader: string) => {
      const signed = express();
      signed.use((req, _res, next) => {
        (req as unknown as { user: { id: string } }).user = { id: reader };
        next();
      });
      signed.use('/profile/design', profileDesignRoutes);
      return signed;
    };
    const empty = await request(as(AUTHOR)).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(empty.body.data.hasStories).toBeUndefined();

    // A story that came down an hour ago: only in the archive, still enough for a highlight.
    await getDb()
      .insert(stories)
      .values({
        oxyUserId: AUTHOR,
        kind: 'text',
        text: 'hi',
        expiresAt: new Date(Date.now() - 3_600_000),
      });
    const own = await request(as(AUTHOR)).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(own.body.data.hasStories).toBe(true);

    // Anyone else, signed in or not, learns nothing of the archive.
    const other = await request(as(OTHER)).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(other.body.data.hasStories).toBeUndefined();
    const signedOut = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(signedOut.body.data.hasStories).toBeUndefined();
  });
});

/**
 * A federated account's origin figures ride the same DTO (OxyHQ/Mention#1126):
 * the Oxy mirror's graph and `createdAt` start the day Mention discovered the
 * actor, so the page reads these instead — and must be able to tell a local
 * account (no `remote` at all) from an origin that did not report a figure (the
 * key absent), neither of which may render as `0`.
 */
describe('profile design remote stats', () => {
  const REMOTE_USER = 'remote-design-user';
  const domain = 'profile-design-remote.test';
  const uri = `https://${domain}/users/someone`;

  afterEach(async () => {
    await deleteActorsByUris([uri]);
  });

  async function seedActor(overrides: { followersUrl?: string; remoteCreatedAt?: Date } = {}) {
    const row = await upsertActor(
      uri,
      {
        protocol: 'activitypub',
        username: 'someone',
        domain,
        acct: `someone@${domain}`,
        summary: '',
        type: 'Person',
        manuallyApprovesFollowers: false,
        discoverable: true,
        memorial: false,
        suspended: false,
        followingUrl: `${uri}/following`,
        followersCount: 0,
        followingCount: 57,
        postsCount: 9,
        lastFetchedAt: new Date(),
        ...overrides,
      },
      [],
    );
    await setActorOxyUserId(row!.id, REMOTE_USER);
  }

  it('serves the origin totals and published date for a federated account', async () => {
    await seedActor({
      followersUrl: `${uri}/followers`,
      remoteCreatedAt: new Date('2022-11-05T00:00:00.000Z'),
    });

    const response = await request(app).get(`/profile/design/${REMOTE_USER}`).expect(200);

    expect(response.body.data.remote).toEqual({
      followersCount: 0,
      followingCount: 57,
      joinedAt: '2022-11-05T00:00:00.000Z',
    });
  });

  it('omits what the origin did not report', async () => {
    await seedActor();

    const response = await request(app).get(`/profile/design/${REMOTE_USER}`).expect(200);

    expect(response.body.data.remote).toEqual({ followingCount: 57 });
  });

  it('carries no remote block for a local account', async () => {
    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);

    expect(response.body.data).not.toHaveProperty('remote');
  });
});

describe('profile design Ethos total', () => {
  it("serves Oxy's total beside the counts", async () => {
    byUsername.mockResolvedValue({ reputationTotal: 420 });

    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);

    expect(response.body.data.ethosTotal).toBe(420);
    // The former name, served until every client reads the new one.
    expect(response.body.data.reputationTotal).toBe(420);
  });

  it('serves a zero total and omits an unavailable total', async () => {
    const zero = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(zero.body.data.ethosTotal).toBe(0);

    byUsername.mockResolvedValue({});
    const missing = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(missing.body.data).not.toHaveProperty('ethosTotal');

    byUsername.mockRejectedValue(new Error('oxy down'));
    const failed = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(failed.body.data).not.toHaveProperty('ethosTotal');
  });

  it('keeps it from a viewer who may not see the profile', async () => {
    byUsername.mockResolvedValue({ reputationTotal: 420 });
    mockCanView.mockResolvedValue(false);

    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);

    expect(response.body.data).not.toHaveProperty('reputationTotal');
  });
});

describe('GET /profile/design/:userId for an erased account (OxyHQ/Mention#1169)', () => {
  const ERASED = 'profile-design-erased-user';

  afterEach(async () => {
    await getDb().delete(accountErasures).where(eq(accountErasures.oxyUserId, ERASED));
  });

  it('answers 404 once Oxy has told Mention the account was deleted, and 200 for everyone else', async () => {
    // Before: any id answers 200 with a default design, which is what the issue saw.
    await request(app).get(`/profile/design/${ERASED}`).expect(200);

    await recordAccountErasureRequest({
      eventId: `${ERASED}-event`,
      oxyUserId: ERASED,
      source: 'webhook',
      reason: 'account.deleted',
      occurredAt: new Date(),
      retained: false,
      username: null,
    });

    byUsername.mockResolvedValue({ reputationTotal: 420 });
    const erased = await request(app).get(`/profile/design/${ERASED}`).expect(404);
    expect(JSON.stringify(erased.body)).not.toContain('420');
    await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
  });
});

/**
 * The page's layout is how it is drawn, not what it shows: it reaches every
 * viewer, a viewer of a private profile included, and only when its owner chose.
 */
describe('profile design layout', () => {
  afterEach(async () => {
    await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, AUTHOR));
  });

  it('omits the layout of an account whose owner never chose one', async () => {
    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(response.body.data.profileLayout).toBeUndefined();
  });

  it('says the stored layout, to a viewer with access and to one without', async () => {
    await updateUserSettings(AUTHOR, { set: { profileLayout: 'publication' } });

    const full = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(full.body.data.profileLayout).toBe('publication');

    mockCanView.mockResolvedValue(false);
    const redacted = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(redacted.body.data.profileLayout).toBe('publication');
    expect(redacted.body.data.postsCount).toBeUndefined();
  });

  it('clears back to the default when the owner unsets it', async () => {
    await updateUserSettings(AUTHOR, { set: { profileLayout: 'standard' } });
    await updateUserSettings(AUTHOR, { unset: { profileLayout: '' } });
    const response = await request(app).get(`/profile/design/${AUTHOR}`).expect(200);
    expect(response.body.data.profileLayout).toBeUndefined();
  });
});
