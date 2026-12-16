import { adultSafetyFixture } from '../helpers/adultSafety';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Ethos gates through the REAL `PostCreationService.create`, on the stored rows:
 * a native post by a negative account is refused before anything is written, a
 * federated post is never gated (a remote author has no Oxy Ethos), a locked
 * "links" extra refuses only a post that links, and nothing at all happens while
 * Oxy's scoring is off or Oxy cannot be read.
 */

import { closePostgres, connectPostgres } from '../../db/postgres';
import { clearPostScope, postScope, readPostRow, track } from '../helpers/postFixtures';
import type { EthosStanding } from '../../services/ethos/standing';

const standings = new Map<string, EthosStanding>();

vi.mock('../../services/ethos/standing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ethos/standing')>();
  return {
    ...actual,
    getEthosStanding: vi.fn(async (id: string) => standings.get(id) ?? actual.openStanding(id)),
  };
});
vi.mock('../../services/posts/PostRecentReplierService', () => ({
  recordRecentReplierForPost: vi.fn(async () => undefined),
}));
vi.mock('../../services/posts/postEnrichment', () => ({ enrichIngestedPosts: vi.fn() }));
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async () => []) },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({ safety: adultSafetyFixture() })),
}));
vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));
vi.mock('../../services/media/MediaMetadataService', () => ({
  mediaMetadataService: { enrichFromOxy: vi.fn(async (media: unknown[]) => media) },
  readPersistedMediaFields: vi.fn(() => ({})),
}));

import { postCreationService } from '../../services/posts/PostCreationService';
import { ETHOS_FEATURE_LOCKED, ETHOS_POSTING_RESTRICTED } from '../../services/ethos/gates';

const scope = postScope('post-creation-ethos');
const NEGATIVE = scope.user('negative');
const LOW = scope.user('low');

function standingOf(over: Partial<EthosStanding>): EthosStanding {
  return {
    userId: 'u',
    scoringEnabled: true,
    balance: 0,
    tier: 'new',
    canPost: true,
    features: { links: true, dmStrangers: true, createCommunity: true },
    appealUrl: null,
    ...over,
  };
}

async function create(params: Record<string, unknown>) {
  const post = await postCreationService.create({
    oxyUserId: NEGATIVE,
    content: { text: 'a post' },
    skipNotifications: true,
    skipSocketEmit: true,
    skipFederationDelivery: true,
    ...params,
  } as Parameters<typeof postCreationService.create>[0]);
  track(scope, post.id);
  return post;
}

beforeAll(async () => {
  await connectPostgres();
});
beforeEach(() => {
  standings.clear();
  standings.set(
    NEGATIVE,
    standingOf({
      balance: -5,
      tier: 'negative',
      canPost: false,
      features: { links: false, dmStrangers: false, createCommunity: false },
    }),
  );
  standings.set(
    LOW,
    standingOf({ features: { links: false, dmStrangers: true, createCommunity: true } }),
  );
});
afterEach(async () => {
  await clearPostScope(scope);
});
afterAll(async () => {
  await closePostgres();
});

describe('PostCreationService.create — Ethos gates', () => {
  it('refuses a native post by a negative account and writes nothing', async () => {
    await expect(create({})).rejects.toMatchObject({
      statusCode: 403,
      code: ETHOS_POSTING_RESTRICTED,
    });
    await expect(create({ parentPostId: null, content: { text: 'again' } })).rejects.toMatchObject({
      code: ETHOS_POSTING_RESTRICTED,
    });
  });

  it('never applies to a federated post: a remote author has no Oxy Ethos', async () => {
    const post = await create({
      content: { text: 'a post from another instance' },
      instanceDomain: 'social.example.de',
      federation: { activityId: `https://${scope.name}.test/statuses/1`, sensitive: false },
    });
    expect((await readPostRow(post.id))?.id).toBe(post.id);
  });

  it('is inert while scoring is off, even for an account that would be refused', async () => {
    standings.set(NEGATIVE, standingOf({ ...standings.get(NEGATIVE), scoringEnabled: false }));
    const post = await create({ content: { text: 'see https://example.com' } });
    expect((await readPostRow(post.id))?.id).toBe(post.id);
  });

  it('is open when Oxy cannot say anything about the account', async () => {
    standings.delete(NEGATIVE);
    const post = await create({});
    expect((await readPostRow(post.id))?.id).toBe(post.id);
  });

  it('lets an account at 0 post, and refuses only the link when links are locked', async () => {
    const plain = await create({ oxyUserId: LOW, content: { text: 'no link here' } });
    expect((await readPostRow(plain.id))?.id).toBe(plain.id);
    await expect(
      create({ oxyUserId: LOW, content: { text: 'a link https://example.com/x' } }),
    ).rejects.toMatchObject({ statusCode: 403, code: ETHOS_FEATURE_LOCKED });
  });
});
