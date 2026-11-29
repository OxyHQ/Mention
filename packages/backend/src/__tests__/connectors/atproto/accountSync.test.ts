import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * The background reads of Bluesky accounts, against real `federated_actors` /
 * `federated_follows` rows (this file has its own database: the jobs sweep the
 * whole table). The AppView is not reached: the profile read and
 * `importAuthorFeed` are the import path, mocked at that seam.
 *
 *  - the followed sync reads only followed accounts that are due, the
 *    longest-waiting first, and stamps each one so the next tick skips it;
 *  - the history backfill pages an account's author feed from a persisted
 *    cursor, a bounded number of pages per run, and finishes at the end.
 */

const mocks = vi.hoisted(() => ({
  importAuthorFeed: vi.fn(),
  fetchAndUpsertAtprotoProfile: vi.fn(),
}));
vi.mock('../../../connectors/atproto/post.mapper', () => ({
  importAuthorFeed: mocks.importAuthorFeed,
}));
vi.mock('../../../connectors/atproto/profile.mapper', () => ({
  fetchAndUpsertAtprotoProfile: mocks.fetchAndUpsertAtprotoProfile,
}));

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  FOLLOWED_SYNC_PAGE_SIZE,
  HISTORY_CHEAP_POSTS,
  HISTORY_PAGE_SIZE,
  HISTORY_PAGES_PER_RUN,
  advanceAtprotoHistoryBackfills,
  syncFollowedAtprotoAccounts,
} from '../../../connectors/atproto/accountSync';
import { requestAtprotoCatchUp } from '../../../db/federation/actorRepository';
import { writeJetstreamCursor } from '../../../db/federation/jetstreamCursorRepository';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { federatedActors } from '../../../db/schema/federation';
import { PROBATION_POST_LIMIT } from '../../../connectors/shared/admissionPolicy';
import {
  clearFederationScope,
  federationScope,
  readActor,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('atproto-account-sync');
const MINUTE = 60 * 1000;

function did(name: string): string {
  return `did:plc:${name.padEnd(24, 'a')}`;
}

async function seedBlueskyAccount(
  name: string,
  options: {
    followed: boolean;
    lastOutboxSyncAt?: Date;
    followedAt?: Date;
    followNetwork?: 'atproto' | 'activitypub';
  },
): Promise<string> {
  const uri = did(name);
  await seedActor(scope, {
    protocol: 'atproto',
    uri,
    username: name,
    acct: `${name}.bsky.social`,
    inboxUrl: null,
    outboxUrl: null,
    oxyUserId: scope.user(name),
    lastOutboxSyncAt: options.lastOutboxSyncAt ?? null,
  });
  if (options.followed) {
    await seedFollow(scope, {
      remoteActorUri: uri,
      direction: 'outbound',
      status: 'accepted',
      network: options.followNetwork ?? 'atproto',
      ...(options.followedAt ? { updatedAt: options.followedAt } : {}),
    });
  }
  return uri;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearFederationScope(scope);
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

describe('syncFollowedAtprotoAccounts', () => {
  it('reads followed accounts that are due, oldest first, and stamps them', async () => {
    const now = new Date();
    const neverSynced = await seedBlueskyAccount('neversynced', { followed: true });
    const stale = await seedBlueskyAccount('stale', {
      followed: true,
      lastOutboxSyncAt: new Date(now.getTime() - 60 * MINUTE),
    });
    await seedBlueskyAccount('fresh', {
      followed: true,
      lastOutboxSyncAt: new Date(now.getTime() - MINUTE),
    });
    await seedBlueskyAccount('notfollowed', { followed: false });
    mocks.fetchAndUpsertAtprotoProfile.mockImplementation(async (uri: string) => ({
      externalId: uri,
      oxyUserId: 'oxy-owner',
    }));
    mocks.importAuthorFeed.mockResolvedValue({ posts: [] });

    await syncFollowedAtprotoAccounts(now);

    expect(mocks.importAuthorFeed.mock.calls.map(([actor]) => actor.externalId)).toEqual([
      neverSynced,
      stale,
    ]);
    expect((await readActor(stale))?.lastOutboxSyncAt?.getTime()).toBeGreaterThanOrEqual(
      now.getTime(),
    );

    // Both are stamped, so the next tick has nothing to do.
    mocks.importAuthorFeed.mockClear();
    await syncFollowedAtprotoAccounts(new Date(now.getTime() + MINUTE));
    expect(mocks.importAuthorFeed).not.toHaveBeenCalled();
  });
});

describe('followed sync while Jetstream is healthy', () => {
  const HOUR = 60 * MINUTE;
  const { healthyPollIntervalMs, maxStreamLagMs, pageSize } =
    MtnConfig.federation.followedPollBackoff.atproto;
  const configured = config.federation.followedPollBackoff;
  const now = new Date();
  const ago = (ms: number) => new Date(now.getTime() - ms);
  /** The stream's saved cursor, `lagMs` behind live (unix microseconds). */
  const streamBehind = (lagMs: number) =>
    writeJetstreamCursor('bluesky', String((now.getTime() - lagMs) * 1000));
  /** `[did, page size]` of each account the run read. */
  const reads = () =>
    mocks.importAuthorFeed.mock.calls
      .map(([actor, options]) => [actor.externalId, options.limit] as const)
      .sort();

  async function seedAccounts() {
    const longAgo = ago(30 * 24 * HOUR);
    return {
      delivered: await seedBlueskyAccount('delivered', {
        followed: true,
        followedAt: longAgo,
        lastOutboxSyncAt: ago(HOUR),
      }),
      overdue: await seedBlueskyAccount('overdue', {
        followed: true,
        followedAt: longAgo,
        lastOutboxSyncAt: ago(healthyPollIntervalMs + HOUR),
      }),
      justFollowed: await seedBlueskyAccount('justfollowed', {
        followed: true,
        followedAt: ago(5 * MINUTE),
        lastOutboxSyncAt: ago(30 * MINUTE),
      }),
      // A follow the stream does not track: nothing delivers its posts.
      untracked: await seedBlueskyAccount('untracked', {
        followed: true,
        followedAt: longAgo,
        followNetwork: 'activitypub',
        lastOutboxSyncAt: ago(HOUR),
      }),
    };
  }

  beforeEach(() => {
    config.federation.followedPollBackoff = 'enforce';
    mocks.fetchAndUpsertAtprotoProfile.mockImplementation(async (uri: string) => ({
      externalId: uri,
      oxyUserId: 'oxy-owner',
    }));
    mocks.importAuthorFeed.mockResolvedValue({ posts: [] });
  });

  afterAll(async () => {
    config.federation.followedPollBackoff = configured;
    await streamBehind(24 * HOUR);
  });

  it('waits for the long interval only on accounts the stream is delivering', async () => {
    const accounts = await seedAccounts();
    await streamBehind(MINUTE);

    await syncFollowedAtprotoAccounts(now);

    expect(reads()).toEqual(
      (
        [
          [accounts.overdue, pageSize],
          [accounts.justFollowed, FOLLOWED_SYNC_PAGE_SIZE],
          [accounts.untracked, pageSize],
        ] as const
      ).toSorted(),
    );
  });

  it.each([
    ['the stream is behind', maxStreamLagMs + MINUTE],
    ['the stream has not moved in hours', 5 * HOUR],
  ])('reads everyone on the short cadence when %s', async (_label, lag) => {
    const accounts = await seedAccounts();
    await streamBehind(lag);

    await syncFollowedAtprotoAccounts(now);

    // Everyone is read; a read after a wait still asks for the wider page.
    expect(reads()).toEqual(
      (
        [
          [accounts.delivered, pageSize],
          [accounts.overdue, pageSize],
          [accounts.justFollowed, FOLLOWED_SYNC_PAGE_SIZE],
          [accounts.untracked, pageSize],
        ] as const
      ).toSorted(),
    );
  });

  it.each(['shadow', 'off'] as const)('reads everyone due in %s', async (mode) => {
    config.federation.followedPollBackoff = mode;
    await seedAccounts();
    await streamBehind(MINUTE);

    await syncFollowedAtprotoAccounts(now);

    expect(reads()).toHaveLength(4);
    expect(reads().every(([, limit]) => limit === FOLLOWED_SYNC_PAGE_SIZE)).toBe(true);
  });

  it('reads an account the stream asked to catch up on', async () => {
    const accounts = await seedAccounts();
    await streamBehind(MINUTE);

    await requestAtprotoCatchUp([accounts.delivered]);
    await syncFollowedAtprotoAccounts(now);

    expect(reads().map(([uri]) => uri)).toContain(accounts.delivered);
    // Answered: stamped like any read.
    expect((await readActor(accounts.delivered))?.lastOutboxSyncAt?.getTime()).toBeGreaterThan(
      now.getTime() - MINUTE,
    );
  });

  it.each([
    ['none pending when it started', false],
    ['one already pending when it started', true],
  ])('keeps a catch-up requested during a read, with %s', async (_label, pending) => {
    const accounts = await seedAccounts();
    await streamBehind(MINUTE);
    if (pending) await requestAtprotoCatchUp([accounts.overdue], now.getTime() - MINUTE);
    mocks.importAuthorFeed.mockImplementation(async (actor: { externalId: string }) => {
      // The page is already fetched; the stream now misses a newer post.
      if (actor.externalId === accounts.overdue) {
        await requestAtprotoCatchUp([accounts.overdue], now.getTime());
      }
      return { posts: [] };
    });

    await syncFollowedAtprotoAccounts(now);
    expect((await readActor(accounts.overdue))?.lastOutboxSyncAt?.getUTCFullYear()).toBeLessThan(
      2000,
    );

    mocks.importAuthorFeed.mockClear();
    await syncFollowedAtprotoAccounts(new Date(now.getTime() + MINUTE));
    expect(reads().map(([uri]) => uri)).toContain(accounts.overdue);
  });
});

describe('advanceAtprotoHistoryBackfills', () => {
  it('pages the author feed from the saved cursor until it ends', async () => {
    const uri = await seedBlueskyAccount('history', { followed: true });
    mocks.fetchAndUpsertAtprotoProfile.mockResolvedValue({
      externalId: uri,
      oxyUserId: scope.user('history'),
    });
    const pages = HISTORY_PAGES_PER_RUN + 2;
    mocks.importAuthorFeed.mockImplementation(async (_actor, { cursor }) => {
      const index = cursor ? Number(cursor) : 0;
      return { posts: [{}], cursor: index + 1 < pages ? String(index + 1) : undefined };
    });

    const first = new Date();
    await advanceAtprotoHistoryBackfills(first);
    expect(mocks.importAuthorFeed).toHaveBeenCalledTimes(HISTORY_PAGES_PER_RUN);
    expect((await readActor(uri))?.outboxBackfill).toMatchObject({
      status: 'pending',
      cursorUrl: String(HISTORY_PAGES_PER_RUN),
      pageCount: HISTORY_PAGES_PER_RUN,
    });

    await advanceAtprotoHistoryBackfills(new Date(first.getTime() + MINUTE));
    expect(mocks.importAuthorFeed.mock.calls[HISTORY_PAGES_PER_RUN][1]).toMatchObject({
      cursor: String(HISTORY_PAGES_PER_RUN),
    });
    expect((await readActor(uri))?.outboxBackfill).toMatchObject({
      status: 'complete',
      pageCount: pages,
      importedCount: pages,
    });

    // A finished account is not picked again.
    mocks.importAuthorFeed.mockClear();
    await advanceAtprotoHistoryBackfills(new Date(first.getTime() + 2 * MINUTE));
    expect(mocks.importAuthorFeed).not.toHaveBeenCalled();
  });

  describe('the history of an account nobody here follows', () => {
    const federation = config.federation as { importAdmission: string };
    const defaults = { ...federation };
    afterEach(() => {
      Object.assign(federation, defaults);
    });

    /** An opened account with few posts: the walk reads it without a follow. */
    async function openedAccount(): Promise<string> {
      const uri = await seedBlueskyAccount('opened', {
        followed: false,
        lastOutboxSyncAt: new Date(),
      });
      await getDb()
        .update(federatedActors)
        .set({ postsCount: HISTORY_CHEAP_POSTS })
        .where(eq(federatedActors.uri, uri));
      mocks.fetchAndUpsertAtprotoProfile.mockResolvedValue({
        externalId: uri,
        oxyUserId: scope.user('opened'),
      });
      mocks.importAuthorFeed.mockImplementation(async (_actor, { cursor }) => ({
        posts: [],
        cursor: cursor ? undefined : 'older',
      }));
      return uri;
    }

    it('is walked as before while admission only measures', async () => {
      await openedAccount();

      await advanceAtprotoHistoryBackfills(new Date());

      expect(mocks.importAuthorFeed.mock.calls.map(([, options]) => options)).toEqual([
        { limit: HISTORY_PAGE_SIZE, origin: 'discovery_backfill', alreadyRead: 0 },
        {
          limit: HISTORY_PAGE_SIZE,
          cursor: 'older',
          origin: 'discovery_backfill',
          alreadyRead: HISTORY_PAGE_SIZE,
        },
      ]);
    });

    it('stops at one probation page under enforce, and a follow resumes it', async () => {
      federation.importAdmission = 'enforce';
      const uri = await openedAccount();
      const first = new Date();

      await advanceAtprotoHistoryBackfills(first);

      expect(mocks.importAuthorFeed.mock.calls.map(([, options]) => options)).toEqual([
        { limit: PROBATION_POST_LIMIT, origin: 'discovery_backfill', alreadyRead: 0 },
      ]);
      expect((await readActor(uri))?.outboxBackfill).toMatchObject({
        status: 'complete',
        cursorUrl: 'older',
        pageCount: 1,
      });

      mocks.importAuthorFeed.mockClear();
      await advanceAtprotoHistoryBackfills(new Date(first.getTime() + MINUTE));
      expect(mocks.importAuthorFeed).not.toHaveBeenCalled();

      await seedFollow(scope, {
        remoteActorUri: uri,
        direction: 'outbound',
        status: 'accepted',
        network: 'atproto',
      });
      await advanceAtprotoHistoryBackfills(new Date(first.getTime() + 2 * MINUTE));

      expect(mocks.importAuthorFeed.mock.calls.map(([, options]) => options)).toEqual([
        {
          limit: HISTORY_PAGE_SIZE,
          cursor: 'older',
          origin: 'followed_outbox',
          alreadyRead: HISTORY_PAGE_SIZE,
        },
      ]);
      expect((await readActor(uri))?.outboxBackfill).toMatchObject({ status: 'complete' });
      expect((await readActor(uri))?.outboxBackfill?.cursorUrl).toBeUndefined();
    });
  });
});
