/**
 * The retention of imported federated posts: `pruneFederatedRetention` (the
 * operator's one-shot) and the nightly job over the same run, plus the unknown-end
 * follow-edge expiry. It sweeps whole tables, so this file runs against its own
 * database (`isolatedDatabaseFiles.ts`).
 *
 * One test per rule: above all every reason a post is KEPT, then what goes under
 * each deadline, the nightly cap, the dry run, the cursors, the re-checks inside
 * the delete, and how a run takes a failure. Every test starts with the
 * community-note holds imported (an empty export), so a live run may delete.
 */

import { randomBytes } from 'node:crypto';
import { DEADLOCK_DETECTED, sqlStateOf } from '@oxy.so/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, type SQL, sql } from 'drizzle-orm';
import { IMPORT_PLATFORMS, MtnConfig, PostType, PostVisibility } from '@mention/shared-types';

import { config } from '../../config';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { insertPostRecord } from '../../db/posts/postRepository';
import type { PostRecordInput } from '../../db/posts/postRecord';
import { adminScriptCursors } from '../../db/schema/adminScripts';
import { articles } from '../../db/schema/articles';
import { notifications } from '../../db/schema/discovery';
import { bookmarks, likes, postOriginEngagement } from '../../db/schema/engagement';
import { eventAttendance } from '../../db/schema/events';
import {
  federatedActors,
  federatedFollows,
  federatedMediaDeletions,
  federationDeliveryQueue,
  remoteActorRefs,
  remoteFollowEdges,
} from '../../db/schema/federation';
import { federationPostImports } from '../../db/schema/federationImports';
import { FEED_INTERACTION_EVENTS, feedInteractions } from '../../db/schema/feeds';
import { postgates, threadgates } from '../../db/schema/gates';
import { contentLabels, labelers, REPORT_CATEGORIES, reports } from '../../db/schema/moderation';
import { commercePostDailyMetrics } from '../../db/schema/commerce';
import { postImports } from '../../db/schema/imports';
import { engagementOutbox } from '../../db/schema/outbox';
import { polls } from '../../db/schema/polls';
import {
  postAuthorships,
  postContentVariants,
  postCorrections,
  postMentions,
  postTransportCopies,
} from '../../db/schema/postContent';
import { postEquivalenceClusters, postEquivalenceMembers, posts } from '../../db/schema/posts';
import {
  postBoostContributions,
  postBoostImpressions,
  postBoostPots,
  postPromotions,
} from '../../db/schema/promotions';
import { postQuality, qualitySignals } from '../../db/schema/quality';
import { upsertRemoteFollowEdges } from '../../db/federation/remoteGraphRepository';
import { deletePostRows, inPostRemovalTransaction } from '../../db/posts/postCounters';
import { postRetentionHolds } from '../../db/schema/retention';
import { trackFeedInteractions } from '../../mtn/feed/FeedInteractionTracker';
import {
  SCRIPT_NAME,
  type FederatedRetentionOptions,
  pruneFederatedRetention,
} from '../../scripts/pruneFederatedRetention';
import { referrers, SQL_RULES, textArray } from '../../services/federation/retention/facts';
import {
  createRetentionGate,
  parseRetentionWindow,
} from '../../services/federation/retention/gate';
import {
  communityNotesImported,
  holdRefs,
  importCommunityNoteSubjects,
} from '../../services/federation/retention/holds';
import { RETENTION_LIMITS } from '../../services/federation/retention/limits';
import {
  addNightDeleted,
  lockNightDeleted,
  nightDeleted,
  nightKey,
  nightOxyRequests,
} from '../../services/federation/retention/night';
import { FederatedRetentionNightlyJob } from '../../services/federation/retention/nightlyJob';
import { idFloor } from '../../services/federation/retention/policy';
import { prunePosts } from '../../services/federation/retention/prunePosts';
import {
  holdInteractionLog,
  publicNativeAnswerQuery,
  UNLISTED_KINDS,
  unlistedPageQuery,
} from '../../services/federation/retention/sweep';
import { ExpirySweepJob } from '../../services/scheduling/ExpirySweepJob';
import {
  drawCommunityNotesToRate,
  writeCommunityNote,
} from '../../services/moderation/communityNotes/CommunityNotesService';
import type { lookupOxyUsers } from '../../utils/oxyUserLookup';
import { waitUntilBlocked } from '../helpers/serviceFixtures';

/** CrowdSource, holding the notes this file writes and hands out. */
const crowdSource = vi.hoisted(() => ({ drawn: [] as string[] }));
vi.mock('../../services/moderation/crowdSourceClient', () => {
  const note = (externalSubjectId: string) => ({
    id: `note-${externalSubjectId}`,
    externalSubjectId,
    text: 'context',
    sourceUrls: [],
    status: 'needs_ratings',
    createdAt: '2026-11-01T00:00:00.000Z',
  });
  return {
    getCrowdSourceClient: () => ({
      communityNotes: {
        write: async (input: { externalSubjectId: string }) => note(input.externalSubjectId),
        drawToRate: async () =>
          crowdSource.drawn.map((id) => ({ note: note(id), expiresAt: '2026-12-01T00:00:00Z' })),
      },
    }),
  };
});

const DAY_MS = 24 * 60 * 60 * 1000;
interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  Plans?: PlanNode[];
}

/** 03:00 UTC today: inside the nightly window, whenever the suite runs. */
const NOW = new Date(new Date().setUTCHours(3, 0, 0, 0));
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);
/** Past the longer deadline. */
const OLD = 200;
/** Between the two deadlines. */
const MIDDLE = 45;
const ORIGIN = 'https://retention.test';

// ── Accounts ────────────────────────────────────────────────────────────────

/** Followers Oxy reports; `undefined` is a count Oxy did not send. */
const followers = new Map<string, number | undefined>();
/** Accounts Oxy cannot answer for. */
const unanswered = new Set<string>();
/** Runs while Oxy is being asked: between a batch's read and its delete. */
let duringLookup: (() => Promise<void>) | undefined;

/** Accounts named `remote-…` are federated; everyone else is local. */
const lookup = vi.fn(async (ids: readonly string[]) => {
  const hook = duringLookup;
  duringLookup = undefined;
  await hook?.();
  return {
    found: ids
      .filter((id) => !unanswered.has(id))
      .map((id) => ({
        id,
        type: id.startsWith('remote-') ? 'federated' : 'local',
        _count: { followers: followers.has(id) ? followers.get(id) : 0 },
      })),
    missing: [],
    failed: ids.filter((id) => unanswered.has(id)),
  };
}) as unknown as typeof lookupOxyUsers & ReturnType<typeof vi.fn>;

const actorUri = (name: string): string => `${ORIGIN}/users/${name}`;

/** A `federated_actors` row linked to an Oxy account. */
function actorRow(uri: string, username: string, oxyUserId: string) {
  return {
    protocol: 'activitypub' as const,
    uri,
    username,
    domain: 'retention.test',
    acct: `${username}@retention.test`,
    oxyUserId,
  };
}

async function actor(name: string, oxyUserId = `remote-${name}`): Promise<void> {
  await getDb()
    .insert(federatedActors)
    .values(actorRow(actorUri(name), name, oxyUserId))
    .onConflictDoNothing();
}

async function follow(
  remoteActorUri: string,
  status: 'accepted' | 'pending' | 'rejected' = 'accepted',
  direction: 'outbound' | 'inbound' = 'outbound',
): Promise<void> {
  await getDb()
    .insert(federatedFollows)
    .values({ localUserId: 'local-u', remoteActorUri, direction, status });
}

// ── Posts ───────────────────────────────────────────────────────────────────

let seq = 0;

/** A uuid v7 minted `days` ago: how a post says when it was imported. */
function importedId(days: number): string {
  const tail = randomBytes(6).toString('hex');
  return `${idFloor('uuid', ago(days)).slice(0, 24)}${tail}`;
}

type Overrides = Partial<PostRecordInput> & { importedDaysAgo?: number };

const BODY = 'A post that says something about the day, in enough words to be a post.';

async function insert(input: PostRecordInput, importedDaysAgo: number) {
  const post = await insertPostRecord(input);
  // The ledger row an import writes beside the post, stamped when it happened.
  await getDb()
    .insert(federationPostImports)
    .values({ postId: post.id, createdAt: ago(importedDaysAgo) })
    .onConflictDoUpdate({
      target: federationPostImports.postId,
      set: { createdAt: ago(importedDaysAgo) },
    });
  return post;
}

/** An external post by `remote-<author>`, imported {@link OLD} days ago unless told. */
async function federated(author = 'a', overrides: Overrides = {}) {
  seq += 1;
  const { importedDaysAgo = OLD, ...input } = overrides;
  const owner = `remote-${author}`;
  await actor(author);
  return insert(
    {
      id: importedId(importedDaysAgo),
      oxyUserId: owner,
      authorship: [{ oxyUserId: owner, role: 'owner', status: 'accepted' }],
      type: PostType.TEXT,
      visibility: PostVisibility.PUBLIC,
      status: 'published',
      content: { variants: [{ source: 'author', text: `${BODY} ${seq}`, tag: 'en' }] },
      federation: {
        actorUri: actorUri(author),
        activityId: `${ORIGIN}/notes/${seq}`,
        url: `${ORIGIN}/@${author}/${seq}`,
      },
      createdAt: ago(importedDaysAgo),
      ...input,
    },
    importedDaysAgo,
  );
}

/** A reply to `parent`, in its thread. */
async function reply(
  parent: { id: string; threadId?: string | null },
  author = 'r',
  overrides: Overrides = {},
) {
  return federated(author, {
    parentPostId: parent.id,
    threadId: parent.threadId ?? parent.id,
    ...overrides,
  });
}

/** A post by a local user. */
async function local(overrides: Overrides = {}) {
  seq += 1;
  const { importedDaysAgo = OLD, ...input } = overrides;
  return insertPostRecord({
    id: importedId(importedDaysAgo),
    oxyUserId: 'local-u',
    authorship: [{ oxyUserId: 'local-u', role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: `local ${seq}`, tag: 'en' }] },
    createdAt: ago(importedDaysAgo),
    ...input,
  });
}

/** Content the quality judge rejects on its shape alone. */
const hashtagStuffed = {
  content: { variants: [{ source: 'author' as const, text: '#one #two #three #four', tag: 'en' }] },
};
const brokenBody = {
  content: {
    variants: [{ source: 'author' as const, text: 'see javascript:void(0) here', tag: 'en' }],
  },
};
const picture = (text = 'lol') => ({
  type: PostType.IMAGE,
  content: {
    variants: [{ source: 'author' as const, text, tag: 'en' }],
    media: [{ id: `picture-${(seq += 1)}`, type: 'image' as const }],
  },
});

async function exists(id: string): Promise<boolean> {
  const rows = await getDb().select({ id: posts.id }).from(posts).where(eq(posts.id, id));
  return rows.length === 1;
}

async function surviving(ids: readonly { id: string }[]): Promise<boolean[]> {
  return Promise.all(ids.map((post) => exists(post.id)));
}

const IMPORT_SCOPE = 'holds:community-notes';

async function cursorScopes(): Promise<string[]> {
  const rows = await getDb().select({ scope: adminScriptCursors.scope }).from(adminScriptCursors);
  return rows.map((row) => row.scope);
}

/** As if nobody had imported the community notes yet. */
async function forgetImport(): Promise<void> {
  await getDb().delete(adminScriptCursors).where(eq(adminScriptCursors.scope, IMPORT_SCOPE));
}

/** A reply that was never linked: it only names its parent. */
async function unlinked(parentUri: string, author = 'u', overrides: Overrides = {}) {
  seq += 1;
  return federated(author, {
    federation: {
      actorUri: actorUri(author),
      activityId: `${ORIGIN}/notes/unlinked-${seq}`,
      inReplyTo: parentUri,
    },
    ...overrides,
  });
}

const uriOf = (post: { federation?: { activityId?: string | null } | null }): string => {
  const uri = post.federation?.activityId;
  if (!uri) throw new Error('post without an activity id');
  return uri;
};

/** A thread nothing keeps, for a reply that lost its parent but not its thread. */
async function inAnotherThread(): Promise<Overrides> {
  const root = await federated('elsewhere', { importedDaysAgo: 5 });
  return { threadId: root.id };
}

/** Runs `then` on the nth Oxy question from now. */
function onLookup(nth: number, then: () => Promise<unknown>): typeof lookupOxyUsers {
  let asked = 0;
  return (async (...args: Parameters<typeof lookupOxyUsers>) => {
    asked += 1;
    if (asked === nth) await then();
    return lookup(...args);
  }) as typeof lookupOxyUsers;
}

async function run(overrides: Partial<FederatedRetentionOptions> = {}) {
  const report = await pruneFederatedRetention({
    dryRun: false,
    phases: ['posts'],
    now: NOW,
    lookup,
    ...overrides,
  });
  const lanes = report.posts?.lanes;
  if (!lanes) throw new Error('no posts report');
  return { ...report, posts: report.posts, standard: lanes.standard, short: lanes.short };
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  followers.clear();
  unanswered.clear();
  crowdSource.drawn = [];
  duringLookup = undefined;
  lookup.mockClear();
  // This file owns its database: start every test from empty tables.
  await getDb().execute(sql`
    truncate posts, likes, bookmarks, notifications, reports, content_labels, labelers,
      federated_follows, federated_actors, federation_delivery_queue, admin_script_cursors,
      remote_follow_edges, remote_actor_refs, federated_media_deletions, feed_interactions,
      postgates, threadgates, post_retention_holds cascade
  `);
  await importCommunityNoteSubjects([], 0, { confirmEmpty: true });
});

afterAll(async () => {
  await closePostgres();
});

describe('the two deadlines', () => {
  it('deletes an unengaged post imported over 90 days ago, with its family', async () => {
    const old = await federated('a', { importedDaysAgo: 91 });
    const younger = await federated('a', { importedDaysAgo: 89 });

    const report = await run();

    expect(await surviving([old, younger])).toEqual([false, true]);
    expect(report.standard).toMatchObject({ scanned: 1, deleted: 1 });
    expect(report.short).toMatchObject({ scanned: 1, deleted: 0 });
    expect(report.short.keptBy.passesQuality).toBe(1);
    // The family went by its foreign keys.
    expect(
      await getDb()
        .select({ id: postContentVariants.id })
        .from(postContentVariants)
        .where(eq(postContentVariants.postId, old.id)),
    ).toEqual([]);
  });

  it('counts the age from the import, not from the publication date', async () => {
    // Somebody asked for this history today: years old where it was written.
    const requested = await federated('a', { importedDaysAgo: 1, createdAt: ago(900) });

    const report = await run();

    expect(await exists(requested.id)).toBe(true);
    expect(report.posts.deleted).toBe(0);
  });

  it('keeps a post the import ledger saw recently, however old its id', async () => {
    const seenAgain = await federated('a');
    await getDb()
      .update(federationPostImports)
      .set({ createdAt: ago(10) })
      .where(eq(federationPostImports.postId, seenAgain.id));

    const report = await run();

    expect(await exists(seenAgain.id)).toBe(true);
    expect(report.standard.keptBy.tooRecent).toBe(1);
  });

  it('keeps a post whose id does not say when it was imported', async () => {
    const odd = await federated('a', { id: '1-not-an-id-shape' });

    const report = await run();

    expect(await exists(odd.id)).toBe(true);
    expect(report.standard.keptBy.unknownImportTime).toBe(1);
  });

  it('reads the import time of a legacy id, and walks those first', async () => {
    const legacy = (days: number) =>
      `${idFloor('legacy', ago(days)).slice(0, 8)}${randomBytes(8).toString('hex')}`;
    const old = await federated('a', { id: legacy(OLD) });
    const recent = await federated('a', { id: legacy(20), importedDaysAgo: 20 });
    const uuid = await federated('a');

    const report = await run({ postBatchSize: 1, limit: 1 });
    expect(await surviving([old, uuid])).toEqual([false, true]);
    expect(report.posts.stopped).toBe('scan-cap');

    await run();
    expect(await surviving([recent, uuid])).toEqual([true, false]);
  });

  it('refuses a deadline shorter than the owner’s', async () => {
    await expect(run({ standardAgeDays: 60 })).rejects.toThrow(/under 90 days/);
    await expect(run({ shortAgeDays: 7 })).rejects.toThrow(/between 30 days/);
  });

  it('takes a longer deadline when asked', async () => {
    const post = await federated('a', { importedDaysAgo: 100 });

    await run({ standardAgeDays: 120 });

    expect(await exists(post.id)).toBe(true);
  });
});

describe('the quality minimum, which decides the deadline', () => {
  it('takes a post below it after 30 days, and not before', async () => {
    const stuffed = await federated('a', { importedDaysAgo: MIDDLE, ...hashtagStuffed });
    const broken = await federated('a', { importedDaysAgo: 31, ...brokenBody });
    const fresh = await federated('a', { importedDaysAgo: 29, ...hashtagStuffed });
    const fine = await federated('a', { importedDaysAgo: MIDDLE });

    const report = await run();

    expect(await surviving([stuffed, broken, fresh, fine])).toEqual([false, false, true, true]);
    expect(report.short).toMatchObject({ scanned: 3, deleted: 2 });
  });

  it('takes a recycled image from an image farm, judged on the account’s posts', async () => {
    const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
    const farm = [];
    for (let index = 0; index < minSample; index += 1) {
      farm.push(await federated('farm', { importedDaysAgo: MIDDLE, ...picture() }));
    }

    const report = await run();

    expect(report.short.deleted).toBe(minSample);
    expect(await surviving(farm)).toEqual(farm.map(() => false));
  });

  it('keeps a picture to the longer deadline when its account is too new to judge', async () => {
    const lone = await federated('new', { importedDaysAgo: MIDDLE, ...picture() });

    const report = await run();

    expect(await exists(lone.id)).toBe(true);
    expect(report.short.keptBy.passesQuality).toBe(1);
  });

  it('keeps to the longer deadline past its budget of account histories', async () => {
    const { minSample } = MtnConfig.feed.recommendationQuality.imageFarm;
    for (let index = 0; index < minSample; index += 1) {
      await federated('farm', { importedDaysAgo: MIDDLE, ...picture() });
    }

    const report = await run({ maxHistoryReads: 0 });

    expect(report.short.deleted).toBe(0);
  });

  it('keeps to the longer deadline what another judge holds worth keeping', async () => {
    const vouched = await federated('a', { importedDaysAgo: MIDDLE, ...hashtagStuffed });
    await getDb().insert(postQuality).values({
      postId: vouched.id,
      judge: 'vision',
      verdict: 'keep',
      revision: 1,
      judgedAt: NOW,
    });

    await run();

    expect(await exists(vouched.id)).toBe(true);
  });

  it('does not trust a stored rejection the post no longer earns', async () => {
    const post = await federated('a', { importedDaysAgo: MIDDLE });
    await getDb().insert(postQuality).values({
      postId: post.id,
      judge: 'rules',
      verdict: 'junk',
      reason: 'image_farm',
      revision: 1,
      judgedAt: NOW,
    });

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('takes everything unkept at 90 days, whatever its quality, and its verdicts with it', async () => {
    const fine = await federated();
    await getDb().insert(postQuality).values({
      postId: fine.id,
      judge: 'vision',
      verdict: 'keep',
      revision: 1,
      judgedAt: NOW,
    });
    await getDb()
      .insert(postOriginEngagement)
      .values({ postId: fine.id, source: 'activitypub', likes: 500, observedAt: NOW });
    await getDb().insert(likes).values({ userId: 'remote-a', postId: fine.id });

    const report = await run();

    expect(report.posts.deleted).toBe(1);
    expect(await exists(fine.id)).toBe(false);
    expect(await getDb().select().from(postOriginEngagement)).toEqual([]);
    expect(await getDb().select().from(likes)).toEqual([]);
  });
});

describe('kept for good: native posts and what a person here interacted with', () => {
  type Interaction = (post: {
    id: string;
    federation?: { activityId?: string };
  }) => Promise<unknown>;
  const interactions: Array<[string, string, Interaction]> = [
    [
      'a local like',
      'localAccount',
      (post) => getDb().insert(likes).values({ userId: 'local-u', postId: post.id }),
    ],
    [
      'a local downvote',
      'localAccount',
      (post) => getDb().insert(likes).values({ userId: 'local-u', postId: post.id, value: -1 }),
    ],
    [
      'a bookmark',
      'bookmarked',
      (post) => getDb().insert(bookmarks).values({ userId: 'local-u', postId: post.id }),
    ],
    [
      'a notification',
      'notified',
      (post) =>
        getDb().insert(notifications).values({
          recipientId: 'local-u',
          actorId: 'remote-a',
          type: 'like',
          entityId: post.id,
          entityType: 'post',
        }),
    ],
    [
      'a report',
      'moderation',
      (post) =>
        getDb()
          .insert(reports)
          .values({
            reportedType: 'post',
            reportedId: post.id,
            reporter: 'local-u',
            categories: [REPORT_CATEGORIES[0]],
          }),
    ],
    [
      'a label',
      'moderation',
      async (post) => {
        const [labeler] = await getDb()
          .insert(labelers)
          .values({ name: 'l', creatorId: 'local-u' })
          .returning({ id: labelers.id });
        await getDb().insert(contentLabels).values({
          labelerId: labeler.id,
          targetType: 'post',
          targetId: post.id,
          labelSlug: 'spam',
          createdBy: 'local-u',
        });
      },
    ],
    [
      'an entry in the interaction log under its source URI',
      'interacted',
      (post) =>
        getDb()
          .insert(feedInteractions)
          .values({
            userId: 'local-u',
            postUri: post.federation?.activityId ?? '',
            event: 'click',
            feedDescriptor: 'for_you',
          }),
    ],
    [
      'a translation somebody asked for',
      'interacted',
      (post) =>
        getDb()
          .update(posts)
          .set({ translatedLanguages: ['es'] })
          .where(eq(posts.id, post.id)),
    ],
    [
      'a quality signal',
      'interacted',
      (post) =>
        getDb().insert(qualitySignals).values({
          source: 'viewer',
          sourceRef: post.id,
          verdict: 'junk',
          postId: post.id,
          actorOxyUserId: 'local-u',
        }),
    ],
    [
      'a poll nobody here voted in',
      'feature',
      (post) =>
        getDb()
          .insert(polls)
          .values({ postId: post.id, question: 'which?', createdBy: 'remote-a', endsAt: NOW }),
    ],
    [
      'an article',
      'feature',
      (post) => getDb().insert(articles).values({ postId: post.id, createdBy: 'remote-a' }),
    ],
    [
      'an RSVP',
      'feature',
      (post) =>
        getDb()
          .insert(eventAttendance)
          .values({ postId: post.id, oxyUserId: 'local-u', status: 'going' }),
    ],
    [
      'a reply gate named by its source URI',
      'feature',
      (post) =>
        getDb()
          .insert(threadgates)
          .values({
            postId: 'elsewhere',
            postUri: post.federation?.activityId ?? '',
            createdBy: 'local-u',
          }),
    ],
    [
      'a quote gate',
      'feature',
      (post) =>
        getDb()
          .insert(postgates)
          .values({ postId: post.id, postUri: `at://${post.id}`, createdBy: 'local-u' }),
    ],
    [
      'a delivery still queued for dispatch',
      'pendingDelivery',
      (post) =>
        getDb()
          .insert(engagementOutbox)
          .values({
            id: `outbox-${post.id}`,
            kind: 'post.like',
            revision: 1,
            payloadActorOxyUserId: 'local-u',
            payloadPostId: post.id,
            payloadRelationshipId: 'r',
            expiresAt: NOW,
          }),
    ],
    [
      'a mention of a local account',
      'localAccount',
      (post) => getDb().insert(postMentions).values({ postId: post.id, oxyUserId: 'local-u' }),
    ],
    [
      'a local co-author',
      'localAccount',
      (post) =>
        getDb().insert(postAuthorships).values({
          postId: post.id,
          oxyUserId: 'local-u',
          role: 'collaborator',
          status: 'accepted',
        }),
    ],
    [
      'a correction',
      'feature',
      (post) =>
        getDb().insert(postCorrections).values({
          postId: post.id,
          revision: 1,
          previousText: 'before',
          correctedByOxyUserId: 'remote-a',
        }),
    ],
    [
      'commerce metrics',
      'feature',
      (post) =>
        getDb().insert(commercePostDailyMetrics).values({ postId: post.id, day: '2026-11-01' }),
    ],
    [
      'a cross-post cluster',
      'feature',
      async (post) => {
        const [cluster] = await getDb()
          .insert(postEquivalenceClusters)
          .values({ confidence: 'declared' })
          .returning({ id: postEquivalenceClusters.id });
        await getDb().insert(postEquivalenceMembers).values({
          clusterId: cluster.id,
          postId: post.id,
          networkDomain: 'retention.test',
          evidence: 'same words',
        });
      },
    ],
    [
      'a user import',
      'feature',
      (post) =>
        getDb().insert(postImports).values({
          postId: post.id,
          oxyUserId: 'local-u',
          platform: IMPORT_PLATFORMS[0],
          sourceId: post.id,
          sourceUrl: 'https://archive.test/1',
          importBatchId: 'batch',
        }),
    ],
    [
      'a promotion bought before boosts',
      'feature',
      (post) =>
        getDb().insert(postPromotions).values({
          postId: post.id,
          authorOxyUserId: 'remote-a',
          tier: 'small',
          purchasedImpressions: 100,
          status: 'completed',
        }),
    ],
    [
      'a boost pot, even a spent one',
      'feature',
      (post) => getDb().insert(postBoostPots).values({ postId: post.id }),
    ],
    [
      'a boost contribution nobody has paid yet',
      'feature',
      (post) =>
        getDb()
          .insert(postBoostContributions)
          .values({ postId: post.id, contributorOxyUserId: 'local-u', amountFair: 1 }),
    ],
    [
      'a delivery of its boost',
      'feature',
      (post) =>
        getDb()
          .insert(postBoostImpressions)
          .values({ postId: post.id, viewerOxyUserId: 'local-u', day: '2026-11-01' }),
    ],
    [
      'a remote reply under it',
      'referenced',
      (post) => federated('r', { parentPostId: post.id, threadId: post.id }),
    ],
    [
      'a remote quote of it',
      'referenced',
      (post) => federated('q', { type: PostType.QUOTE, quoteOf: post.id }),
    ],
    [
      'a remote repost of it',
      'referenced',
      (post) =>
        federated('s', { type: PostType.REPOST, boostOf: post.id, content: { variants: [] } }),
    ],
  ];

  /**
   * Every column that names a post, and what a row in it means here: the case
   * above that proves it keeps the post, or why it may go with the post. A new
   * one fails this until somebody decides.
   */
  const GOES_WITH_THE_POST = 'goes';
  const POST_REFERENCES: Readonly<Record<string, string>> = {
    'articles.post_id': 'an article',
    'bookmarks.post_id': 'a bookmark',
    'commerce_post_daily_metrics.post_id': 'commerce metrics',
    'engagement_outbox.payload_post_id': 'a delivery still queued for dispatch',
    'event_attendance.post_id': 'an RSVP',
    'feed_interactions.post_uri': 'an entry in the interaction log under its source URI',
    'likes.post_id': 'a local like',
    'polls.post_id': 'a poll nobody here voted in',
    'post_authorships.post_id': 'a local co-author',
    'post_boost_contributions.post_id': 'a boost contribution nobody has paid yet',
    'post_boost_impressions.post_id': 'a delivery of its boost',
    'post_boost_pots.post_id': 'a boost pot, even a spent one',
    'post_corrections.post_id': 'a correction',
    'post_equivalence_members.post_id': 'a cross-post cluster',
    'post_imports.post_id': 'a user import',
    'post_mentions.post_id': 'a mention of a local account',
    'post_promotions.post_id': 'a promotion bought before boosts',
    'postgates.post_id': 'a quote gate',
    'postgates.post_uri': 'a quote gate',
    'posts.parent_post_id': 'a remote reply under it',
    'posts.quote_of': 'a remote quote of it',
    'posts.repost_of': 'a remote repost of it',
    'posts.thread_id': 'a remote reply under it',
    'quality_signals.post_id': 'a quality signal',
    'threadgates.post_id': 'a reply gate named by its source URI',
    'threadgates.post_uri': 'a reply gate named by its source URI',
    // What describes the post, is derived from it, or records its import.
    'federation_post_import_reasons.post_id': GOES_WITH_THE_POST,
    'federation_post_imports.post_id': GOES_WITH_THE_POST,
    'post_attachments.post_id': GOES_WITH_THE_POST,
    'post_classification_topic_refs.post_id': GOES_WITH_THE_POST,
    'post_content_variants.post_id': GOES_WITH_THE_POST,
    'post_engagement_ranks.post_id': GOES_WITH_THE_POST,
    'post_evaluations.post_id': GOES_WITH_THE_POST,
    'post_hashtags.post_id': GOES_WITH_THE_POST,
    'post_link_previews.post_id': GOES_WITH_THE_POST,
    'post_media.post_id': GOES_WITH_THE_POST,
    // The network's own totals; a `keep` verdict only lengthens the deadline.
    'post_origin_engagement.post_id': GOES_WITH_THE_POST,
    'post_quality.post_id': GOES_WITH_THE_POST,
    'post_recent_repliers.post_id': GOES_WITH_THE_POST,
    // Only a post that is not public has recipients, and that keeps it.
    'post_recipients.post_id': GOES_WITH_THE_POST,
    'post_safety_assessments.post_id': GOES_WITH_THE_POST,
    'post_source_keys.post_id': GOES_WITH_THE_POST,
    'post_sources.post_id': GOES_WITH_THE_POST,
    'post_transport_copies.post_id': GOES_WITH_THE_POST,
    // An operator's ledger of failed fetches.
    'repair_fetch_failures.post_id': GOES_WITH_THE_POST,
    'topic_affinity_posts.post_id': GOES_WITH_THE_POST,
    'trend_story_posts.post_id': GOES_WITH_THE_POST,
  };

  it('has decided about every column that names a post', async () => {
    const columns = await getDb().execute<{ name: string }>(sql`
      select name from (
        select c.conrelid::regclass::text || '.' || a.attname as name
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
        where c.contype = 'f' and c.confrelid = 'posts'::regclass
        union
        select table_name || '.' || column_name from information_schema.columns
        where table_schema = 'public' and column_name ~ 'post_(id|ids|uri)$'
      ) as every
      order by name
    `);

    expect(columns.map((column) => column.name).sort()).toEqual(
      Object.keys(POST_REFERENCES).sort(),
    );
    const cases = new Set(interactions.map(([name]) => name));
    for (const decision of Object.values(POST_REFERENCES)) {
      if (decision !== GOES_WITH_THE_POST) expect(cases).toContain(decision);
    }
  });

  it.each(interactions)('keeps a post with %s', async (_name, reason, interact) => {
    const touched = await federated();
    const untouched = await federated();
    await interact(touched);

    const report = await run();

    expect(await surviving([touched, untouched])).toEqual([true, false]);
    expect(report.standard.keptBy).toMatchObject({ [reason]: 1 });
    expect(report.standard.preflightBlocked).toBe(0);
  });

  it('keeps a native post, a pinned or curated one, and anything not public and published', async () => {
    const native = await local();
    const pinned = await federated('a', { metadata: { isPinned: true } });
    const curated = await federated();
    await getDb().update(posts).set({ curated: true }).where(eq(posts.id, curated.id));
    const followersOnly = await federated('a', { visibility: PostVisibility.FOLLOWERS_ONLY });
    const restricted = await federated('a', { status: 'restricted' });
    const incomplete = await federated('a', { status: 'incomplete' });

    const report = await run();

    expect(report.posts.deleted).toBe(0);
    expect(
      await surviving([native, pinned, curated, followersOnly, restricted, incomplete]),
    ).toEqual([true, true, true, true, true, true]);
    expect(report.standard.keptBy).toMatchObject({ local: 1, pinnedOrCurated: 2, notPublic: 3 });
  });

  it('keeps what a local user reposted, quoted or replied to', async () => {
    const reposted = await federated();
    await local({ type: PostType.REPOST, boostOf: reposted.id, content: { variants: [] } });
    const quoted = await federated();
    await local({ type: PostType.QUOTE, quoteOf: quoted.id });
    const repliedTo = await federated();
    await local({ parentPostId: repliedTo.id, threadId: repliedTo.id });

    const report = await run();

    expect(report.posts.deleted).toBe(0);
    expect(await surviving([reposted, quoted, repliedTo])).toEqual([true, true, true]);
  });

  it('keeps a remote repost, quote and reply of a native post', async () => {
    const original = await local();
    const remoteRepost = await federated('a', {
      type: PostType.REPOST,
      boostOf: original.id,
      content: { variants: [] },
    });
    const remoteQuote = await federated('a', { type: PostType.QUOTE, quoteOf: original.id });
    const remoteReply = await reply(original);

    await run();

    expect(await surviving([remoteRepost, remoteQuote, remoteReply])).toEqual([true, true, true]);
  });

  it('keeps a post that mentions a local account, or that one co-wrote', async () => {
    const mention = await federated('a', { mentions: ['local-u'] });
    const coWritten = await federated('a', {
      authorship: [
        { oxyUserId: 'remote-a', role: 'owner', status: 'accepted' },
        { oxyUserId: 'local-u', role: 'collaborator', status: 'accepted' },
      ],
    });

    const report = await run();

    expect(await surviving([mention, coWritten])).toEqual([true, true]);
    expect(report.standard.keptBy.localAccount).toBe(2);
  });

  it('keeps a post whose owner is not provably remote', async () => {
    // A moved or projected identity: an actor row pointing at a LOCAL person.
    await actor('moved', 'local-moved');
    const moved = await federated('moved', {
      oxyUserId: 'local-moved',
      authorship: [{ oxyUserId: 'local-moved', role: 'owner', status: 'accepted' }],
    });
    // No actor row at all: local, without asking Oxy.
    const unlinked = await federated('gone');
    await getDb().delete(federatedActors).where(eq(federatedActors.oxyUserId, 'remote-gone'));

    const report = await run();

    expect(await surviving([moved, unlinked])).toEqual([true, true]);
    expect(report.standard.keptBy.localAccount).toBe(2);
  });

  it('keeps a post with no owner: nothing can say whether it is followed', async () => {
    const orphan = await federated('a', { oxyUserId: null, authorship: [] });

    const report = await run();

    expect(await exists(orphan.id)).toBe(true);
    expect(report.standard.keptBy.unknownAuthor).toBe(1);
  });
});

describe('kept while followed', () => {
  it.each(['accepted', 'pending'] as const)(
    'keeps every post of an account with a %s follow, under both deadlines',
    async (status) => {
      await follow(actorUri('f'), status);
      const old = await federated('f');
      const junk = await federated('f', { importedDaysAgo: MIDDLE, ...hashtagStuffed });

      const report = await run();

      expect(await surviving([old, junk])).toEqual([true, true]);
      expect(report.standard.keptBy.followed).toBe(1);
      expect(report.short.keptBy.followed).toBe(1);
    },
  );

  it('does not keep an account for a follower of theirs here, or a rejected follow', async () => {
    await follow(actorUri('a'), 'accepted', 'inbound');
    await follow(actorUri('b'), 'rejected');
    const follower = await federated('a');
    const rejected = await federated('b');

    await run();

    expect(await surviving([follower, rejected])).toEqual([false, false]);
  });

  it('lets an account go once nobody follows it', async () => {
    await follow(actorUri('f'));
    const post = await federated('f');
    await run();
    expect(await exists(post.id)).toBe(true);

    await getDb().delete(federatedFollows);
    await run();

    expect(await exists(post.id)).toBe(false);
  });

  it('keeps an account followed in the Oxy graph alone', async () => {
    followers.set('remote-a', 1);
    const post = await federated('a');

    const report = await run();

    expect(await exists(post.id)).toBe(true);
    expect(report.standard.keptBy.followed).toBe(1);
  });

  it('keeps an account whose follower count Oxy did not send', async () => {
    followers.set('remote-a', undefined);
    const post = await federated('a');

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('keeps a post of an account followed under another of its actors', async () => {
    await actor('linked');
    await getDb()
      .insert(federatedActors)
      .values(actorRow(`${ORIGIN}/users/linked-elsewhere`, 'linked-elsewhere', 'remote-linked'));
    await follow(`${ORIGIN}/users/linked-elsewhere`);
    const post = await federated('linked');

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('keeps a post another transport of which is followed', async () => {
    const post = await federated('a');
    await getDb()
      .insert(postTransportCopies)
      .values({
        postId: post.id,
        actorUri: 'https://bridge.test/users/a',
        objectUri: 'https://bridge.test/notes/1',
        facts: { objectUri: 'https://bridge.test/notes/1' },
      } as typeof postTransportCopies.$inferInsert);
    await follow('https://bridge.test/users/a');

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('keeps a Bluesky account followed through its Bridgy Fed actor', async () => {
    const post = await federated('a', {
      federation: { actorUri: 'did:plc:abc', activityId: 'at://did:plc:abc/post/1' },
    });
    await follow('https://bsky.brid.gy/ap/did:plc:abc');

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('keeps a post written in a followed community', async () => {
    await actor('community');
    await follow(actorUri('community'));
    const post = await federated('a', { communityOxyUserId: 'remote-community' });

    await run();

    expect(await exists(post.id)).toBe(true);
  });
});

describe('kept conversations', () => {
  const unremarkable = async () => {
    const root = await federated('root');
    return { root, leaf: await reply(root, 'leaf') };
  };

  it('takes a conversation nobody here is part of, leaves first, a layer per pass', async () => {
    const { root, leaf } = await unremarkable();

    const first = await run();
    expect(await surviving([root, leaf])).toEqual([true, false]);
    expect(first.standard.passCompleted).toBe(true);

    // The pass finished, so the next run starts over and the root is a leaf now.
    await run();
    expect(await exists(root.id)).toBe(false);
  });

  it('keeps the replies under a post somebody here bookmarked', async () => {
    const { root, leaf } = await unremarkable();
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: root.id });

    const report = await run();

    expect(await surviving([root, leaf])).toEqual([true, true]);
    expect(report.standard.keptBy.conversation).toBe(1);
  });

  it('keeps the replies under a followed account’s post', async () => {
    await follow(actorUri('root'));
    const { root, leaf } = await unremarkable();

    await run();

    expect(await surviving([root, leaf])).toEqual([true, true]);
  });

  it('keeps the other branches of a thread somebody here liked one reply of', async () => {
    const root = await federated('root');
    const liked = await reply(root, 'b');
    const sibling = await reply(root, 'c');
    const nephew = await reply(sibling, 'd');
    await getDb().insert(likes).values({ userId: 'local-u', postId: liked.id });

    await run();

    expect(await surviving([root, liked, sibling, nephew])).toEqual([true, true, true, true]);
  });

  it('keeps a thread a local user replied in', async () => {
    const root = await federated('root');
    const sibling = await reply(root);
    await local({ parentPostId: root.id, threadId: root.id });

    await run();

    expect(await surviving([root, sibling])).toEqual([true, true]);
  });

  it('keeps the replies under a post a local user quoted', async () => {
    const { root, leaf } = await unremarkable();
    await local({ type: PostType.QUOTE, quoteOf: root.id });

    await run();

    expect(await exists(leaf.id)).toBe(true);
  });

  it('keeps a quote of a followed account’s post', async () => {
    await follow(actorUri('root'));
    const root = await federated('root');
    const quote = await federated('a', { type: PostType.QUOTE, quoteOf: root.id });

    await run();

    expect(await exists(quote.id)).toBe(true);
  });

  it('keeps a deep reply under a native post whose links carry no thread', async () => {
    const mine = await local();
    const first = await federated('a', { parentPostId: mine.id });
    const second = await federated('b', { parentPostId: first.id });

    await run();

    expect(await surviving([first, second])).toEqual([true, true]);
  });

  it('keeps a reply never linked to the kept post it names', async () => {
    const root = await federated('root');
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: root.id });
    const broken = await unlinked(uriOf(root), 'a', await inAnotherThread());

    const report = await run();

    expect(await exists(broken.id)).toBe(true);
    expect(report.standard.keptBy.conversation).toBe(1);
  });

  it('keeps an unlinked reply to something on this server', async () => {
    const broken = await unlinked(
      `https://${config.federation.domain}/ap/users/me/posts/gone`,
      'a',
      await inAnotherThread(),
    );

    const report = await run();

    expect(await exists(broken.id)).toBe(true);
    expect(report.standard.keptBy.conversation).toBe(1);
  });

  it('keeps a reply linked to nothing: its conversation cannot be read', async () => {
    const orphan = await unlinked('https://elsewhere.test/notes/never-imported');

    const report = await run();

    expect(await exists(orphan.id)).toBe(true);
    expect(report.standard.keptBy.unlinkedReply).toBe(1);
  });

  it('keeps the replies under a root whose thread somebody joined by parent link alone', async () => {
    const root = await federated('root');
    const branch = await federated('a', { parentPostId: root.id });
    const liked = await federated('b', { parentPostId: root.id });
    await getDb().insert(likes).values({ userId: 'local-u', postId: liked.id });

    await run();

    expect(await surviving([root, branch, liked])).toEqual([true, true, true]);
  });

  it('keeps a reply in a thread too large to read through', async () => {
    const root = await federated('root');
    const replies = [];
    for (let index = 0; index <= RETENTION_LIMITS.conversation.maxThreadPosts; index += 1) {
      replies.push(await reply(root, 'many'));
    }

    const report = await run();

    expect(report.standard.deleted).toBe(0);
    expect(report.standard.keptBy.conversationTooLarge).toBe(replies.length);
  }, 60_000);

  it('keeps a reply deeper than the walk goes', async () => {
    let parent = await federated('root');
    for (let depth = 0; depth <= RETENTION_LIMITS.conversation.maxDepth; depth += 1) {
      parent = await federated('chain', { parentPostId: parent.id });
    }

    const report = await run();

    expect(await exists(parent.id)).toBe(true);
    expect(report.standard.keptBy.conversationTooLarge).toBe(1);
  }, 60_000);
});

describe('the delete', () => {
  it('queues the re-hosted media of what it deletes, and nothing of what it keeps', async () => {
    const withMedia = (id: string) => ({
      content: {
        variants: [{ source: 'author' as const, text: BODY, tag: 'en' }],
        media: [{ id, type: 'image' as const, cachedFromFederation: true }],
      },
    });
    await federated('a', withMedia('file-of-a-pruned-post'));
    const kept = await federated('a', withMedia('file-of-a-kept-post'));
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: kept.id });

    await run();

    expect(
      await getDb().select({ id: federatedMediaDeletions.oxyFileId }).from(federatedMediaDeletions),
    ).toEqual([{ id: 'file-of-a-pruned-post' }]);
  });

  it('takes a pruned reply and repost off the post that stays', async () => {
    const kept = await federated('a', { importedDaysAgo: 1 });
    await reply(kept, 'b');
    await federated('d', { type: PostType.REPOST, boostOf: kept.id, content: { variants: [] } });
    const counters = async () => {
      const [row] = await getDb()
        .select({ comments: posts.statsCommentsCount, reposts: posts.statsRepostsCount })
        .from(posts)
        .where(eq(posts.id, kept.id));
      return row;
    };
    expect(await counters()).toEqual({ comments: 1, reposts: 1 });

    const report = await run();

    expect(report.posts.deleted).toBe(2);
    expect(await counters()).toEqual({ comments: 0, reposts: 0 });
  });

  it('leaves a queued delivery naming a pruned post where it is', async () => {
    const post = await federated();
    await getDb()
      .insert(federationDeliveryQueue)
      .values({
        activityJson: { type: 'Announce', object: post.federation?.activityId },
        targetInbox: `${ORIGIN}/inbox`,
        senderOxyUserId: 'local-u',
        nextAttemptAt: NOW,
      });

    await run();

    expect(await exists(post.id)).toBe(false);
    expect(await getDb().select().from(federationDeliveryQueue)).toHaveLength(1);
  });

  it('fails closed on a batch the preflight refuses, and deletes none of it', async () => {
    const reported = await federated();
    const other = await federated();
    // Filed after the batch's facts were read, before its delete.
    duringLookup = async () => {
      await getDb()
        .insert(reports)
        .values({
          reportedType: 'post',
          reportedId: reported.id,
          reporter: 'local-u',
          categories: [REPORT_CATEGORIES[0]],
        });
    };

    const report = await run();

    expect(report.standard.preflightBlocked).toBe(1);
    expect(report.posts.deleted).toBe(0);
    expect(await surviving([reported, other])).toEqual([true, true]);
  });

  it('keeps a post followed after the batch was read', async () => {
    const post = await federated('late');
    duringLookup = () => follow(actorUri('late'));

    const report = await run();

    expect(await exists(post.id)).toBe(true);
    expect(report.standard.keptAtDelete).toBe(1);
  });

  it('keeps a reply whose thread somebody here joined after it was read', async () => {
    const root = await federated('root', { importedDaysAgo: 1 });
    const candidate = await reply(root, 'a');
    const sibling = await reply(root, 'b', { importedDaysAgo: 1 });
    // The second question is about the conversation, after its rows were read.
    duringLookup = async () => {
      duringLookup = async () => {
        await getDb().insert(likes).values({ userId: 'local-u', postId: sibling.id });
      };
    };

    const report = await run();

    expect(await exists(candidate.id)).toBe(true);
    expect(report.standard.keptAtDelete).toBe(1);
  });

  it('keeps a post saved while the batch was being deleted', async () => {
    const post = await federated();
    let commit!: () => void;
    const held = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let inserted!: () => void;
    const uncommitted = new Promise<void>((resolve) => {
      inserted = resolve;
    });
    // A save still open on another connection: the walk cannot see it yet.
    const saving = getDb().transaction(async (tx) => {
      await tx.insert(bookmarks).values({ userId: 'local-u', postId: post.id });
      inserted();
      await held;
    });
    await uncommitted;

    const pruning = run();
    // Commit only once the prune is waiting on the saved row.
    await waitUntilBlocked();
    commit();
    await saving;
    const report = await pruning;

    expect(await exists(post.id)).toBe(true);
    expect(report.standard).toMatchObject({ deleted: 0, keptAtDelete: 1 });
    expect(
      await getDb().select().from(bookmarks).where(eq(bookmarks.postId, post.id)),
    ).toHaveLength(1);
  });

  it('runs a batch again when it loses a deadlock to a live write', async () => {
    // Postgres aborts whichever side checks for the cycle first. On a loaded
    // runner the prune's check can run before the cycle exists, and then this
    // test's transaction is the victim: stage it again until the prune loses.
    for (let attempt = 1; ; attempt += 1) {
      const kept = await federated('a', { importedDaysAgo: 1 });
      const doomed = await reply(kept, 'b');
      let pruning: ReturnType<typeof run> | undefined;

      try {
        await getDb().transaction(async (tx) => {
          const lock = (id: string) =>
            tx.select({ id: posts.id }).from(posts).where(eq(posts.id, id)).for('update');
          // The child first, against the prune's order: it holds the parent and
          // waits here, and then this transaction asks for the parent.
          await lock(doomed.id);
          pruning = run({ resetCursor: true });
          await waitUntilBlocked();
          await lock(kept.id);
        });
      } catch (error) {
        await pruning;
        if (attempt < 5 && sqlStateOf(error) === DEADLOCK_DETECTED) continue;
        throw error;
      }

      expect((await pruning)?.posts.deleted).toBe(1);
      expect(await exists(doomed.id)).toBe(false);
      return;
    }
  });
});

describe('kept for good: what no record on the post shows', () => {
  const like = (postId: string) => getDb().insert(likes).values({ userId: 'local-u', postId });

  it('keeps a post somebody here wrote a community note about', async () => {
    const noted = await federated('a');
    await writeCommunityNote({
      viewerId: 'local-u',
      postId: noted.id,
      postAuthorId: 'remote-a',
      language: 'en',
      text: 'context',
      sourceUrls: [],
    });

    const report = await run();

    expect(await exists(noted.id)).toBe(true);
    expect(report.standard.keptBy.held).toBe(1);
  });

  it('keeps a post whose note somebody here was handed to rate, and what it answers', async () => {
    const parent = await federated('p');
    const noted = await unlinked(uriOf(parent));
    crowdSource.drawn = [noted.id];
    await drawCommunityNotesToRate('local-v', ['en'], 'key');

    await run();

    expect(await surviving([parent, noted])).toEqual([true, true]);
  });

  /** One log entry per name, as old as told. */
  const log = (names: string[], event: (typeof FEED_INTERACTION_EVENTS)[number], daysAgo = 100) =>
    getDb()
      .insert(feedInteractions)
      .values(
        names.map((postUri) => ({
          userId: 'local-u',
          feedDescriptor: 'for_you',
          postUri,
          event,
          createdAt: ago(daysAgo),
        })),
      );
  const held = async (): Promise<string[]> =>
    (await getDb().select({ ref: postRetentionHolds.ref }).from(postRetentionHolds))
      .map((row) => row.ref)
      .filter((ref) => !ref.startsWith('note-export:'))
      .sort();

  it('writes no hold while an interaction is being recorded', async () => {
    const post = await federated();

    await trackFeedInteractions(
      FEED_INTERACTION_EVENTS.map((event) => ({
        userId: 'local-u',
        feedDescriptor: 'for_you',
        postUri: post.id,
        event,
        timestamp: NOW,
      })),
    );

    expect(await held()).toEqual([]);
  });

  it.each(FEED_INTERACTION_EVENTS.filter((event) => event !== 'impression'))(
    'keeps a post a `%s` was logged on, after the entry has expired',
    async (event) => {
      const acted = await federated('a');
      // Too recent to be walked: only the log leads from it to what it names.
      const parent = await federated('p');
      const broken = await unlinked(uriOf(parent), 'u', {
        ...(await inAnotherThread()),
        importedDaysAgo: 5,
      });
      await log([acted.id, broken.id], event);

      await new ExpirySweepJob().runSweep();
      expect(await getDb().select().from(feedInteractions)).toEqual([]);
      await run();

      expect(await surviving([acted, parent])).toEqual([true, true]);
    },
  );

  it('reads a live entry before deleting too', async () => {
    const parent = await federated('p');
    const broken = await unlinked(uriOf(parent), 'u', {
      ...(await inAnotherThread()),
      importedDaysAgo: 5,
    });
    await log([broken.id], 'click', 1);

    await run();

    expect(await exists(parent.id)).toBe(true);
  });

  it('holds only stored posts something was done to', async () => {
    const parent = await federated('p');
    const scrolled = await federated('s');
    const clicked = await federated('c');
    const named = await federated('n');
    await log([scrolled.id], 'impression');
    await log(
      [clicked.id, uriOf(named), 'anything a client sends', 'x'.repeat(2500), importedId(1)],
      'click',
    );

    await new ExpirySweepJob().runSweep();

    expect(await held()).toEqual([clicked.id, named.id].sort());
    await run();
    expect(await surviving([scrolled, clicked, named, parent])).toEqual([false, true, true, false]);
  });

  it('keeps an impressed post only while the entry lasts, and holds nothing it names', async () => {
    const parent = await federated('p');
    const scrolled = await unlinked(uriOf(parent), 's', await inAnotherThread());
    await log([scrolled.id], 'impression', 1);

    const report = await run();

    expect(report.standard.keptBy.seen).toBe(1);
    expect(await surviving([parent, scrolled])).toEqual([false, true]);
    expect(await held()).toEqual([]);
  });

  it('reads the log a bounded number of pages ahead of its expiry', async () => {
    await log([(await federated()).id], 'click');

    expect(await holdInteractionLog(0)).toBe(false);
    expect(await holdInteractionLog()).toBe(true);
  });

  it('holds writers of the same references, in any order, without a deadlock', async () => {
    for (let round = 0; round < 20; round += 1) {
      const refs = Array.from({ length: 200 }, (_, index) => `ref-${round}-${index}`);
      const reversed = [...refs].reverse();

      await Promise.all([refs, reversed, reversed, refs].map((set) => holdRefs(set)));
    }
    expect(await held()).toHaveLength(20 * 200);
  }, 60_000);

  it('finds a native reply on any page of the posts that are not public', async () => {
    const parent = await federated('p');
    const answered = await unlinked(uriOf(parent), 'u', { importedDaysAgo: 5 });
    // The oldest of its kind: the last the pages reach.
    await local({
      parentPostId: answered.id,
      threadId: answered.id,
      visibility: PostVisibility.FOLLOWERS_ONLY,
      importedDaysAgo: 5,
    });
    await getDb().execute(sql`
      insert into posts (id, oxy_user_id, type, visibility, federation_activity_id)
      select 'hidden-' || n, 'remote-bulk', 'text', 'followers_only', 'https://hidden.test/' || n
      from generate_series(1, ${RETENTION_LIMITS.sweep.pageSize + 100}) as n
    `);

    await run();

    expect(await exists(parent.id)).toBe(true);
  }, 60_000);

  it.each(['like', 'bookmark', 'report'] as const)(
    'keeps the parent an unlinked reply with a %s here names, wherever the reply is',
    async (kind) => {
      const parent = await federated('p');
      // Imported too recently to be walked: only its own record leads to it.
      const reply = await unlinked(uriOf(parent), 'u', { importedDaysAgo: 5 });
      if (kind === 'like') await like(reply.id);
      if (kind === 'bookmark') {
        await getDb().insert(bookmarks).values({ userId: 'local-u', postId: reply.id });
      }
      if (kind === 'report') {
        await getDb()
          .insert(reports)
          .values({
            reportedType: 'post',
            reportedId: reply.id,
            reporter: 'local-u',
            categories: [REPORT_CATEGORIES[0]],
          });
      }

      await run();

      expect(await exists(parent.id)).toBe(true);
    },
  );

  it('goes on past a parent URI too long to hold', async () => {
    const long = `https://long.test/${randomBytes(4000).toString('hex')}`;
    const reply = await unlinked(long, 'u', { importedDaysAgo: 5 });
    await like(reply.id);
    const other = await federated('b');

    await run();

    expect(await exists(other.id)).toBe(false);
  });

  it('keeps the whole chain over a liked reply, through links and names', async () => {
    const top = await federated('top');
    const middle = await unlinked(uriOf(top), 'm', { importedDaysAgo: 5 });
    const leaf = await reply(middle, 'l', { importedDaysAgo: 5 });
    await like(leaf.id);

    await run();

    expect(await exists(top.id)).toBe(true);
  });

  it('takes the parent of an unlinked reply only the network liked', async () => {
    const parent = await federated('p');
    const reply = await unlinked(uriOf(parent), 'u', { importedDaysAgo: 5 });
    await getDb()
      .insert(likes)
      .values({ userId: 'remote-fan', postId: reply.id, provenance: 'origin' });

    await run();

    expect(await exists(parent.id)).toBe(false);
  });

  it.each([PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY])(
    'keeps the parent of an unlinked reply a local user answered (%s)',
    async (visibility) => {
      const parent = await federated('p');
      const reply = await unlinked(uriOf(parent), 'u', { importedDaysAgo: 5 });
      await local({ parentPostId: reply.id, threadId: reply.id, visibility, importedDaysAgo: 5 });

      await run();

      expect(await exists(parent.id)).toBe(true);
    },
  );

  it('keeps the parent named by an unlinked reply of a followed account', async () => {
    await follow(actorUri('friend'));
    // The reply is older than the parent it names, so it is walked first.
    const parentUri = `${ORIGIN}/notes/arrived-later`;
    await unlinked(parentUri, 'friend', { importedDaysAgo: 150 });
    const parent = await federated('p', {
      importedDaysAgo: 120,
      federation: { actorUri: actorUri('p'), activityId: parentUri },
    });

    await run({ postBatchSize: 1 });

    expect(await exists(parent.id)).toBe(true);
  });

  it('keeps the parent of a reply liked while the batch is being decided', async () => {
    const parent = await federated('p');
    const reply = await unlinked(uriOf(parent), 'u', { importedDaysAgo: 5 });

    await run({ lookup: onLookup(1, () => like(reply.id)) });

    expect(await exists(parent.id)).toBe(true);
  });

  it('keeps a reply naming a liked parent by another transport’s URI', async () => {
    const at = 'at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/3kabcdefghij2';
    const parent = await federated('p', {
      importedDaysAgo: 5,
      federation: {
        actorUri: actorUri('p'),
        activityId: `https://bsky.brid.gy/convert/ap/${at}`,
        sourcePostKey: `bluesky:${at}`,
      },
    });
    await like(parent.id);
    const child = await unlinked(at, 'c', await inAnotherThread());

    const report = await run();

    expect(await exists(child.id)).toBe(true);
    expect(report.standard.keptBy.conversation).toBe(1);
  });

  it('keeps the other branches when the thread’s root is gone', async () => {
    const root = await federated('root');
    const middle = await reply(root, 'x', {
      federation: {
        actorUri: actorUri('x'),
        activityId: `${ORIGIN}/notes/middle`,
        inReplyTo: uriOf(root),
      },
    });
    const cousin = await reply(middle, 'c');
    const liked = await reply(middle, 'd');
    await like(liked.id);
    await inPostRemovalTransaction((tx) => deletePostRows(tx, eq(posts.id, root.id)));

    // A dry run records no hold: the conversation alone says so.
    const planned = await run({ dryRun: true });
    expect(planned.posts.deletable).toBe(0);
    await run();

    expect(await surviving([middle, cousin, liked])).toEqual([true, true, true]);
  });

  it.each([
    ['a followed account', async (_post: { id: string }) => follow(actorUri('kept'))],
    [
      'somebody here who had it translated',
      async (post: { id: string }) =>
        getDb()
          .update(posts)
          .set({ translatedLanguages: ['es'] })
          .where(eq(posts.id, post.id)),
    ],
  ])(
    'keeps the sibling a removed root orphaned, walked before the reply of %s',
    async (_name, keep) => {
      const root = await federated('root');
      const answering = (author: string, importedDaysAgo: number) =>
        reply(root, author, {
          importedDaysAgo,
          federation: {
            actorUri: actorUri(author),
            activityId: `${ORIGIN}/notes/sibling-${author}`,
            inReplyTo: uriOf(root),
          },
        });
      const older = await answering('sibling', 150);
      const kept = await answering('kept', 140);
      await keep(kept);
      await inPostRemovalTransaction((tx) => deletePostRows(tx, eq(posts.id, root.id)));

      const report = await run({ postBatchSize: 1 });

      expect(await surviving([older, kept])).toEqual([true, true]);
      expect(report.standard.keptBy.unlinkedReply).toBe(2);
    },
  );

  it('keeps a reply that no longer says what it answers', async () => {
    const root = await federated('root');
    const orphan = await reply(root, 'a');
    await inPostRemovalTransaction((tx) => deletePostRows(tx, eq(posts.id, root.id)));

    const report = await run();

    expect(await exists(orphan.id)).toBe(true);
    expect(report.standard.keptBy.unlinkedReply).toBe(1);
  });

  it('keeps an old repost of a post somebody here liked', async () => {
    const original = await federated('o', { importedDaysAgo: 5 });
    await like(original.id);
    const boost = await federated('booster', {
      type: PostType.REPOST,
      boostOf: original.id,
      content: {},
    });

    await run();

    expect(await exists(boost.id)).toBe(true);
  });
});

describe('before the community notes are imported', () => {
  it('refuses to delete, and a dry run still reports', async () => {
    await forgetImport();
    const post = await federated();

    const refused = await run();
    const planned = await run({ dryRun: true });

    expect(refused.posts).toMatchObject({ stopped: 'backfill-required', scanned: 0 });
    expect(planned.standard.deletable).toBe(1);
    expect(await exists(post.id)).toBe(true);
  });

  it('deletes only once the whole export is in, and keeps every subject of it', async () => {
    await forgetImport();
    const first = await federated('a');
    const parent = await federated('p');
    const second = await unlinked(uriOf(parent));
    const unnoted = await federated('b');
    const holds = (subjects: string[], dryRun = false) =>
      pruneFederatedRetention({
        dryRun,
        phases: ['holds'],
        communityNotes: { subjects, total: 2 },
      });

    expect((await holds([first.id], true)).holds).toEqual({ given: 1, total: 2 });
    expect((await holds([first.id])).holds).toMatchObject({ imported: 1, complete: false });
    // Given again, it counts once.
    expect((await holds([first.id])).holds).toMatchObject({ imported: 1, complete: false });
    expect((await run()).posts.stopped).toBe('backfill-required');
    expect((await holds([second.id])).holds).toMatchObject({ imported: 2, complete: true });
    await run();

    expect(await surviving([first, parent, second, unnoted])).toEqual([true, true, true, false]);
  });

  it('does not open on an empty export nobody confirmed', async () => {
    await forgetImport();

    await expect(importCommunityNoteSubjects([], 0)).rejects.toThrow(/tenant settings/);
    await expect(
      pruneFederatedRetention({
        dryRun: false,
        phases: ['holds'],
        communityNotes: { subjects: [], total: 0 },
      }),
    ).rejects.toThrow(/tenant settings/);
    expect(await communityNotesImported()).toBe(false);
    await importCommunityNoteSubjects([], 0, { confirmEmpty: true });
    expect(await communityNotesImported()).toBe(true);
  });

  it('closes again when a later part contradicts the one that opened it', async () => {
    await forgetImport();
    const noted = await federated('a');
    // A part given its own size as the total.
    expect(await importCommunityNoteSubjects(['x1', 'x2'], 2)).toMatchObject({ complete: true });

    const later = await importCommunityNoteSubjects([noted.id], 4);

    expect(later).toMatchObject({ complete: false, contradicts: true });
    expect((await run()).posts.stopped).toBe('backfill-required');
    expect(await importCommunityNoteSubjects(['x4'], 4)).toEqual({
      imported: 4,
      complete: true,
      contradicts: false,
    });
  });

  it.each([
    ['its own size as the total again', ['x3', 'x4'], 2],
    ['a total under what is imported', ['x3'], 1],
    ['an empty export after rows', [], 0],
  ])('closes on a part with %s', async (_name, subjects, total) => {
    await forgetImport();
    await importCommunityNoteSubjects(['x1', 'x2'], 2);

    const report = await pruneFederatedRetention({
      dryRun: false,
      phases: ['holds'],
      communityNotes: { subjects, total, confirmEmpty: true },
    });

    expect(report.holds).toMatchObject({ complete: false, contradicts: true });
    expect(await communityNotesImported()).toBe(false);
  });

  it('is said out loud by the nightly run, which deletes nothing', async () => {
    await forgetImport();
    const original = { ...config.federation.retention };
    Object.assign(config.federation.retention, { nightly: 'enforce', nightlyWindowUtc: '02-07' });
    const post = await federated();
    const job = new FederatedRetentionNightlyJob((options) => prunePosts({ ...options, lookup }));

    try {
      expect(await job.tick(NOW.getTime())).toBe('ran');
    } finally {
      Object.assign(config.federation.retention, original);
    }
    expect(await exists(post.id)).toBe(true);
  });
});

describe('followed, however the follow is stored', () => {
  it.each([
    ['a handle', 'h@retention.test'],
    ['a handle typed with its @', '@H@Retention.Test'],
  ])('keeps an account followed under %s', async (_name, handle) => {
    await follow(handle);
    const post = await federated('h');

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  it('keeps a Bluesky account followed under its handle', async () => {
    await getDb().insert(federatedActors).values({
      protocol: 'atproto',
      uri: 'did:plc:handlefollowedaccount000',
      username: 'someone',
      domain: 'bsky.social',
      acct: 'someone@bsky.social',
      oxyUserId: 'remote-someone',
    });
    await follow('someone.bsky.social');
    const post = await federated('s', {
      oxyUserId: 'remote-someone',
      authorship: [{ oxyUserId: 'remote-someone', role: 'owner', status: 'accepted' }],
    });

    await run();

    expect(await exists(post.id)).toBe(true);
  });

  /** Oxy answering that `remote-a` has these fields too. */
  const linkedLookup = (fields: Record<string, unknown>) =>
    (async (...args: Parameters<typeof lookupOxyUsers>) => {
      const answer = await lookup(...args);
      return {
        ...answer,
        found: answer.found.map((user) => (user.id === 'remote-a' ? { ...user, ...fields } : user)),
      };
    }) as typeof lookupOxyUsers;

  it('keeps an account with others linked to it, whose followers Oxy counts apart', async () => {
    const post = await federated('a');

    await run({ lookup: linkedLookup({ redirectedUserIds: ['another-account'] }) });

    expect(await exists(post.id)).toBe(true);
  });

  it.each([
    ['actor', { actorUri: `${ORIGIN}/users/elsewhere` }, `${ORIGIN}/users/elsewhere`],
    ['handle', { canonicalAcct: 'a@elsewhere.test' }, 'a@elsewhere.test'],
  ])(
    'keeps an account followed under an %s only Oxy knows it by',
    async (_n, identity, followed) => {
      await follow(followed);
      const post = await federated('a');

      await run({ lookup: linkedLookup({ externalIdentities: [identity] }) });

      expect(await exists(post.id)).toBe(true);
    },
  );

  it('asks Oxy again just before deleting, however recently it answered', async () => {
    const first = await federated('f', { importedDaysAgo: OLD });
    const second = await federated('f', { importedDaysAgo: 150 });
    const gate = {
      failed() {},
      beforeBatch: vi.fn(async () => {
        // After the first batch is gone: one call before the sweep, one a batch.
        if (gate.beforeBatch.mock.calls.length === 3) followers.set('remote-f', 1);
      }),
    };

    await run({ postBatchSize: 1, gate });

    expect(await surviving([first, second])).toEqual([false, true]);
  });

  it('keeps a reply whose conversation’s author is followed in Oxy after it was read', async () => {
    const root = await federated('root', { importedDaysAgo: 5 });
    const candidate = await reply(root, 'a');

    // The third question is the one just before the delete.
    await run({ lookup: onLookup(3, async () => followers.set('remote-root', 1)) });

    expect(await exists(candidate.id)).toBe(true);
  });
});

describe('changed while the batch was being decided', () => {
  it('keeps a quote of a post liked after the conversation was read', async () => {
    const quoted = await federated('q', { importedDaysAgo: 5 });
    const candidate = await federated('c', { type: PostType.QUOTE, quoteOf: quoted.id });

    const report = await run({
      lookup: onLookup(2, () =>
        getDb().insert(likes).values({ userId: 'local-u', postId: quoted.id }),
      ),
    });

    expect(await exists(candidate.id)).toBe(true);
    expect(report.standard.keptAtDelete).toBe(1);
  });
});

describe('the Oxy budget', () => {
  it('stops a run that may ask no more, deleting nothing it has not asked about', async () => {
    const post = await federated();

    const report = await run({ maxOxyRequests: 0 });

    expect(report.posts).toMatchObject({ stopped: 'oxy-budget', deleted: 0 });
    expect(await exists(post.id)).toBe(true);
  });

  it('is one night’s, counted across its runs', async () => {
    await federated('a');
    await run({ maxOxyRequests: 100 });
    const spent = await nightOxyRequests(nightKey(NOW));
    expect(spent).toBeGreaterThan(0);
    const post = await federated('b');

    expect((await run({ maxOxyRequests: spent, resetCursor: true })).posts.stopped).toBe(
      'oxy-budget',
    );
    expect(await exists(post.id)).toBe(true);
  });
});

describe('the nightly cap', () => {
  it('never deletes more than its cap in one night, whoever runs', async () => {
    const all = [await federated(), await federated(), await federated()];

    const first = await run({ maxDeletes: 2 });
    expect(first.posts).toMatchObject({ deleted: 2, stopped: 'night-cap' });
    const again = await run({ maxDeletes: 2 });
    expect(again.posts).toMatchObject({ deleted: 0, stopped: 'night-cap' });
    expect((await surviving(all)).filter(Boolean)).toHaveLength(1);
    expect(await nightDeleted(nightKey(NOW))).toBe(2);

    // The next night has its own count, and takes what the cap cut short.
    const tomorrow = await run({ maxDeletes: 2, now: new Date(NOW.getTime() + DAY_MS) });
    expect(tomorrow.posts.deleted).toBe(1);
    expect((await surviving(all)).filter(Boolean)).toHaveLength(0);
  });

  it('holds across runs at the same time', async () => {
    for (let index = 0; index < 6; index += 1) await federated();

    const [one, two] = await Promise.all([run({ maxDeletes: 3 }), run({ maxDeletes: 3 })]);

    expect(one.posts.deleted + two.posts.deleted).toBe(3);
    expect(await getDb().select().from(posts)).toHaveLength(3);
  });

  it('keeps one night’s count whatever another night writes', async () => {
    const add = (night: string, n: number) =>
      getDb().transaction(async (tx) => {
        await lockNightDeleted(tx, night);
        await addNightDeleted(tx, night, n);
      });
    await add('2026-11-28', 9000);
    await add('2026-11-29', 1);

    expect(await nightDeleted('2026-11-28')).toBe(9000);
  });

  it('refuses a cap over the most a night may delete', async () => {
    await expect(run({ maxDeletes: 100_001 })).rejects.toThrow(/1 to 100000/);
  });
});

describe('dry run and resume', () => {
  it('a dry run reports each deadline and writes nothing', async () => {
    const doomed = await federated('a', {
      content: {
        variants: [{ source: 'author', text: BODY, tag: 'en' }],
        media: [{ id: 'hosted', type: 'image', cachedFromFederation: true }],
      },
    });
    const junk = await federated('a', { importedDaysAgo: MIDDLE, ...hashtagStuffed });
    const kept = await federated();
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: kept.id });

    const report = await run({ dryRun: true });

    expect(report.standard).toMatchObject({ scanned: 2, deletable: 1, deleted: 0 });
    expect(report.standard.keptBy.bookmarked).toBe(1);
    expect(report.short).toMatchObject({ scanned: 1, deletable: 1, deleted: 0 });
    expect(report.standard.deletableByType).toEqual({ text: 1 });
    expect(await surviving([doomed, junk, kept])).toEqual([true, true, true]);
    expect(await cursorScopes()).toEqual([IMPORT_SCOPE]);
    expect(await getDb().select().from(federatedMediaDeletions)).toEqual([]);
    expect(await getDb().select().from(postRetentionHolds)).toEqual([]);
  });

  it('resumes each deadline from its own cursor', async () => {
    const first = await federated('a', { importedDaysAgo: 120 });
    const second = await federated('a', { importedDaysAgo: 110 });
    const third = await federated('a', { importedDaysAgo: 100 });

    // A canary of one post: it deletes the oldest and records where it stopped.
    const canary = await run({ limit: 1, postBatchSize: 1 });
    expect(canary.posts).toMatchObject({ scanned: 1, deleted: 1, stopped: 'scan-cap' });
    expect(await surviving([first, second, third])).toEqual([false, true, true]);
    const cursors = await getDb()
      .select()
      .from(adminScriptCursors)
      .where(eq(adminScriptCursors.script, SCRIPT_NAME));
    expect(cursors.find((row) => row.scope === 'posts:standard')).toMatchObject({
      cursor: `uuid|${first.id}`,
      scanned: 1,
      completedAt: null,
    });

    const rest = await run({ postBatchSize: 1 });
    expect(rest.standard).toMatchObject({ scanned: 2, deleted: 2, passCompleted: true });

    // Idempotent: a re-run finds nothing more to do.
    expect((await run()).posts.deleted).toBe(0);
  });

  it('resumes a new standard pass too, rather than starting over each run', async () => {
    const kept = [await federated('a', { importedDaysAgo: 120 }), await federated()];
    for (const post of kept) {
      await getDb().insert(bookmarks).values({ userId: 'local-u', postId: post.id });
    }
    await run();
    const step = async () => (await run({ limit: 1, postBatchSize: 1 })).standard;

    expect(await step()).toMatchObject({ scanned: 1, passCompleted: false });
    await step();
    const [cursor] = await getDb()
      .select()
      .from(adminScriptCursors)
      .where(eq(adminScriptCursors.scope, 'posts:standard'));
    expect(cursor).toMatchObject({ scanned: 2, completedAt: null });
  });

  it('judges each post once on the short deadline, and meets it again on the long one', async () => {
    const waiting = await federated('a', { importedDaysAgo: MIDDLE });
    expect((await run()).short.scanned).toBe(1);
    expect((await run()).short.scanned).toBe(0);

    const later = new Date(NOW.getTime() + 50 * DAY_MS);
    const report = await run({ now: later });

    expect(report.standard.deleted).toBe(1);
    expect(await exists(waiting.id)).toBe(false);
  });

  it('samples the whole of a deadline’s range, not only its oldest end', async () => {
    for (let index = 0; index < 5; index += 1) {
      await federated('a', { importedDaysAgo: 400 });
    }
    const newest = await federated('b', { importedDaysAgo: 100 });
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: newest.id });

    // One post a stratum.
    const report = await run({ dryRun: true, limit: 2 * RETENTION_LIMITS.sampleStrata });

    expect(report.standard).toMatchObject({ scanned: 2, deletable: 1, passCompleted: false });
    expect(report.standard.keptBy.bookmarked).toBe(1);
  });

  it('measures the unlinked replies, and what keeping them alone saves', async () => {
    await follow(actorUri('friend'));
    await unlinked('https://elsewhere.test/only-the-rule', 'u');
    await unlinked('https://elsewhere.test/followed-too', 'friend');
    const saved = await unlinked('https://elsewhere.test/saved-too', 'u');
    await getDb().insert(bookmarks).values({ userId: 'local-u', postId: saved.id });
    await federated();

    const planned = await run({ dryRun: true });
    const live = await run();

    expect(planned.standard.unlinked).toEqual({ replies: 3, share: 3 / 4, onlyRule: 1 });
    expect(planned.standard).toMatchObject({ deletable: 1 });
    expect(planned.standard.keptBy.followed).toBe(0);
    expect(live.standard.unlinked).toEqual({ replies: 3, share: 3 / 4 });
  });

  it('samples from an import date without touching a cursor', async () => {
    await federated('a', { importedDaysAgo: 150 });
    await federated('a', { importedDaysAgo: 100 });

    const report = await run({ dryRun: true, startAt: ago(120) });

    expect(report.standard.scanned).toBe(1);
  });
});

describe('when something fails', () => {
  const recordingGate = () => ({ beforeBatch: vi.fn(async () => {}), failed: vi.fn() });

  it('deletes nothing it could not ask Oxy about, and tries again smaller', async () => {
    const post = await federated('silent');
    unanswered.add('remote-silent');
    const gate = recordingGate();

    const report = await run({ gate });

    expect(await exists(post.id)).toBe(true);
    // Whole batch, smaller, one post; then it is left behind.
    expect(gate.failed).toHaveBeenCalledTimes(1 + RETENTION_LIMITS.retryBatchSizes.length);
    expect(report.standard).toMatchObject({ skipped: 1, deleted: 0 });
  });

  it('stops after too many failures in a row, keeping its cursor', async () => {
    for (let index = 0; index < 8; index += 1) await federated('silent');
    unanswered.add('remote-silent');
    const gate = createRetentionGate({
      window: parseRetentionWindow('always'),
      pauseMs: 0,
      backoff: { baseMs: 0, maxMs: 0 },
      now: () => NOW.getTime(),
    });

    const report = await run({ gate });

    expect(report.posts.stopped).toBe('database-slow');
    expect(report.posts.deleted).toBe(0);
    expect(report.standard.skipped).toBeLessThanOrEqual(3);
  });
});

describe('the nightly run', () => {
  const retention = config.federation.retention;
  const original = { ...retention };
  afterEach(() => {
    Object.assign(retention, original);
  });
  const mode = (nightly: typeof retention.nightly, nightlyMaxDeletes = 10_000) => {
    Object.assign(retention, { nightly, nightlyMaxDeletes, nightlyWindowUtc: '02-07' });
  };
  const nightly = () => {
    const run = vi.fn((options: Parameters<typeof prunePosts>[0]) =>
      prunePosts({ ...options, lookup }),
    );
    return { job: new FederatedRetentionNightlyJob(run), run };
  };

  it('is off unless configured', async () => {
    expect(original.nightly).toBe('off');
    const post = await federated();
    const { job, run } = nightly();

    expect(await job.tick(NOW.getTime())).toBe('disabled');
    expect(run).not.toHaveBeenCalled();
    expect(await exists(post.id)).toBe(true);
  });

  it('in shadow reports and writes nothing', async () => {
    mode('shadow');
    const post = await federated();
    const { job, run } = nightly();

    expect(await job.tick(NOW.getTime())).toBe('ran');

    expect(run.mock.calls[0][0].dryRun).toBe(true);
    expect(await exists(post.id)).toBe(true);
    expect(await cursorScopes()).toEqual([IMPORT_SCOPE]);
  });

  it('in enforce deletes up to its cap, once a night', async () => {
    mode('enforce', 1);
    const all = [await federated(), await federated()];
    const { job, run } = nightly();

    expect(await job.tick(NOW.getTime())).toBe('ran');
    expect(await job.tick(NOW.getTime() + 60_000)).toBe('done');
    // A task that takes over has the same night's count.
    const successor = nightly();
    await successor.job.tick(NOW.getTime() + 120_000);

    expect(run).toHaveBeenCalledTimes(1);
    expect((await surviving(all)).filter(Boolean)).toHaveLength(1);
  });

  it.each([0, 1, 7, 12])('does not run at %i:00 UTC', async (hour) => {
    mode('enforce');
    const { job, run } = nightly();

    expect(await job.tick(new Date(NOW).setUTCHours(hour))).toBe('outside_window');
    expect(run).not.toHaveBeenCalled();
  });

  it('does not try a night again once the database could not carry it', async () => {
    mode('enforce');
    const slow = vi.fn(async (options: Parameters<typeof prunePosts>[0]) => ({
      ...(await prunePosts({ ...options, lookup, dryRun: true })),
      dryRun: false,
      stopped: 'database-slow' as const,
    }));

    await new FederatedRetentionNightlyJob(slow).tick(NOW.getTime());

    expect(await new FederatedRetentionNightlyJob(slow).tick(NOW.getTime())).toBe('halted');
    expect(slow).toHaveBeenCalledTimes(1);
    expect(await new FederatedRetentionNightlyJob(slow).tick(NOW.getTime() + DAY_MS)).toBe('ran');
  });

  it('halts the night on an error no retry would fix', async () => {
    mode('enforce');
    const broken = vi.fn(async () => {
      throw new TypeError('a bug');
    });

    expect(await new FederatedRetentionNightlyJob(broken).tick(NOW.getTime())).toBe('failed');
    expect(await new FederatedRetentionNightlyJob(broken).tick(NOW.getTime())).toBe('halted');
  });

  it('goes on after the closed hour with a window that spans it', async () => {
    mode('enforce');
    const interrupted = vi.fn(async (options: Parameters<typeof prunePosts>[0]) => ({
      ...(await prunePosts({ ...options, lookup, dryRun: true })),
      stopped: 'window-closed' as const,
    }));
    const job = new FederatedRetentionNightlyJob(interrupted);
    Object.assign(retention, { nightlyWindowUtc: '00-04' });

    expect(await job.tick(new Date(NOW).setUTCHours(0))).toBe('ran');
    expect(await job.tick(new Date(NOW).setUTCHours(1))).toBe('outside_window');
    expect(await job.tick(new Date(NOW).setUTCHours(2))).toBe('ran');
  });

  it('leaves a run it was told to end for the next leader', async () => {
    mode('enforce');
    const post = await federated();
    let job!: FederatedRetentionNightlyJob;
    job = new FederatedRetentionNightlyJob((options) => {
      job.stop();
      return prunePosts({ ...options, lookup });
    });

    expect(await job.tick(NOW.getTime())).toBe('ran');
    expect(await exists(post.id)).toBe(true);

    await nightly().job.tick(NOW.getTime());
    expect(await exists(post.id)).toBe(false);
  });
});

describe('the plans', () => {
  /** Every node reading `posts` in the plan Postgres picks, nothing priced out. */
  async function nodesOnPosts(query: SQL): Promise<string[]> {
    const rows = await getDb().execute<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
      sql`explain (format json) ${query}`,
    );
    const found: string[] = [];
    const walk = (node: PlanNode): void => {
      if (node['Relation Name'] === 'posts') found.push(node['Node Type']);
      for (const child of node.Plans ?? []) walk(child);
    };
    walk(rows[0]['QUERY PLAN'][0].Plan);
    return found;
  }

  it('never walks `posts` to find a referrer, however many the planner expects', async () => {
    // Every row points at one post, so each column looks as if almost everything
    // matches it: the estimate that makes a bare EXISTS walk the table.
    await getDb().execute(sql`
      insert into posts (id, oxy_user_id, type, is_reply, parent_post_id, thread_id, repost_of, quote_of)
      select 'row-' || n, 'remote-bulk', 'text', n > 1,
        case when n > 1 then 'row-1' end, case when n > 1 then 'row-1' end,
        case when n > 1 then 'row-1' end, case when n > 1 then 'row-1' end
      from generate_series(1, 20000) as n
    `);
    await getDb().execute(sql`analyze posts`);
    const ids = ['row-2', 'row-3'];

    // The control: this data does reproduce the walk.
    expect(
      await nodesOnPosts(sql`
        select exists (select 1 from posts c where c.repost_of = p.id)
        from posts p where p.id = any(${textArray(ids)})
      `),
    ).toContain('Seq Scan');

    const rules = await nodesOnPosts(sql`
      select ${SQL_RULES.referenced} from posts p where p.id = any(${textArray(ids)})
    `);
    expect(rules).not.toContain('Seq Scan');
    for (const column of ['repost_of', 'quote_of', 'parent_post_id', 'thread_id'] as const) {
      expect(await nodesOnPosts(referrers(column, sql`${'row-1'}`, sql`c.id`, 201))).not.toContain(
        'Seq Scan',
      );
    }
  }, 60_000);
});

describe('the plans of what a live run reads first', () => {
  async function nodes(query: SQL, relation: string): Promise<string[]> {
    const rows = await getDb().execute<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>(
      sql`explain (format json) ${query}`,
    );
    const found: string[] = [];
    const walk = (node: PlanNode): void => {
      if (node['Relation Name'] === relation) found.push(node['Node Type']);
      for (const child of node.Plans ?? []) walk(child);
    };
    walk(rows[0]['QUERY PLAN'][0].Plan);
    return found;
  }

  it('finds native posts without walking `posts`, however many are not public', async () => {
    await getDb().execute(sql`
      insert into posts (id, oxy_user_id, type, visibility, federation_activity_id)
      select 'bulk-' || n, 'remote-bulk', 'text',
        case when n % 2 = 0 then 'followers_only' else 'public' end,
        case when n % 2000 > 1 then 'https://bulk.test/' || n end
      from generate_series(1, 40000) as n
    `);
    await getDb().execute(sql`vacuum analyze posts`);
    const end = { at: new Date().toISOString(), id: 'bulk-9' };

    expect(await nodes(publicNativeAnswerQuery(), 'posts')).not.toContain('Seq Scan');
    for (const kind of UNLISTED_KINDS) {
      for (const after of [undefined, end]) {
        expect(
          await nodes(unlistedPageQuery(kind, after, RETENTION_LIMITS.sweep.pageSize), 'posts'),
        ).not.toContain('Seq Scan');
      }
    }
  }, 60_000);

  it('finds a post’s queued deliveries on an index', async () => {
    await getDb().execute(sql`
      insert into posts (id, oxy_user_id, type, federation_activity_id)
      select 'queued-' || n, 'remote-bulk', 'text', 'https://queued.test/' || n
      from generate_series(1, 20000) as n
    `);
    await getDb().execute(sql`
      insert into engagement_outbox (id, kind, revision, payload_post_id,
        payload_actor_oxy_user_id, payload_relationship_id, expires_at)
      select 'event-' || n, 'post.like', 1, 'queued-' || n, 'someone', 'r', now()
      from generate_series(1, 20000) as n
    `);
    await getDb().execute(sql`analyze engagement_outbox`);

    expect(
      await nodes(
        sql`select 1 from engagement_outbox where payload_post_id = 'queued-7'`,
        'engagement_outbox',
      ),
    ).not.toContain('Seq Scan');
  }, 60_000);
});

describe('follow edges', () => {
  const ALICE = `${ORIGIN}/users/alice`;
  const BOB = `${ORIGIN}/users/bob`;
  const STRANGER = `${ORIGIN}/users/stranger`;

  it('drains unknown-end edges past the chosen TTL and never touches a known pair', async () => {
    await getDb()
      .insert(federatedActors)
      .values([actorRow(ALICE, 'alice', 'remote-alice'), actorRow(BOB, 'bob', 'remote-bob')]);
    const twentyDaysAgo = ago(20);
    await upsertRemoteFollowEdges(
      [
        { sourceUri: ALICE, targetUri: BOB },
        { sourceUri: ALICE, targetUri: STRANGER },
      ],
      twentyDaysAgo,
    );

    // The sweep's own 30-day TTL would keep both; the owner chose 7.
    const dry = await pruneFederatedRetention({
      dryRun: true,
      phases: ['follow-edges'],
      edgeUnknownTtlDays: 7,
      now: NOW,
    });
    expect(dry.followEdges?.deleted).toBe(0);

    const live = await pruneFederatedRetention({
      dryRun: false,
      phases: ['follow-edges'],
      edgeUnknownTtlDays: 7,
      now: NOW,
    });

    expect(live.followEdges?.deleted).toBe(1);
    const left = await getDb()
      .select({ uri: remoteActorRefs.uri })
      .from(remoteFollowEdges)
      .innerJoin(remoteActorRefs, eq(remoteActorRefs.id, remoteFollowEdges.targetId));
    expect(left).toEqual([{ uri: BOB }]);
    // The stranger's node went with its last edge.
    const refs = await getDb()
      .select({ uri: remoteActorRefs.uri })
      .from(remoteActorRefs)
      .where(inArray(remoteActorRefs.uri, [STRANGER]));
    expect(refs).toEqual([]);
  });
});
