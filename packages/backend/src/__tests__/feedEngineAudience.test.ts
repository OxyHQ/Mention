import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The engine's always-on AUDIENCE check (`buildAudiencePredicate`): every
 * definition, a custom feed's included, drops a candidate targeted at languages
 * the reader does not read, and a repost or quote of one, even when its source
 * forgot the SQL predicate. A definition made only of sources the reader opened
 * on purpose (`audienceExempt`: saved, a profile) keeps them. FAKE modules and
 * the same mocked heavy services as `feedEngine.test.ts`; the referenced-post
 * lookup is mocked too, so nothing here needs Postgres.
 */

const outsideAudience = vi.hoisted(() => new Set<string>());
const collaborations = vi.hoisted(() => new Set<string>());
vi.mock('../db/posts/audienceReferences', () => ({
  findAcceptedCollaborations: vi.fn(async (ids: Iterable<string>, viewerId?: string) =>
    viewerId ? new Set([...ids].filter((id) => collaborations.has(id))) : new Set<string>(),
  ),
  findReferencesOutsideAudience: vi.fn(
    async (ids: Iterable<string>, viewer: { viewerBaseLanguages?: readonly string[] }) =>
      viewer.viewerBaseLanguages?.length
        ? new Set([...ids].filter((id) => outsideAudience.has(id)))
        : new Set<string>(),
  ),
}));

const sessionMemory = vi.hoisted(() => ({
  enabled: false,
  states: new Map<string, unknown>(),
  posts: new Map<string, unknown>(),
  sequence: 0,
}));
const gateContentLoad = vi.hoisted(() =>
  vi.fn(
    async (ids: string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { variants: [{ source: 'author' as const, text: 'Persisted useful text' }] },
        ]),
      ),
  ),
);
const revokedSocial = vi.hoisted(() => new Set<string>());
vi.mock('../services/feed/socialFeedEvidence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/feed/socialFeedEvidence')>()),
  attachSocialFeedContext: vi.fn(async () => undefined),
  eligibleSocialPostIds: vi.fn(
    async (ids: string[]) => new Set(ids.filter((id) => !revokedSocial.has(id))),
  ),
}));
vi.mock('../mtn/feed/RankedFeedSession', async (importOriginal) => {
  const original = await importOriginal<typeof import('../mtn/feed/RankedFeedSession')>();
  return {
    ...original,
    rankedFeedSessionStore: {
      available: () => sessionMemory.enabled,
      save: async (state: unknown) => {
        const key = `fs1:test-${++sessionMemory.sequence}`;
        sessionMemory.states.set(key, JSON.parse(JSON.stringify(state)));
        return key;
      },
      load: async (key: string, binding: string) => {
        const state = sessionMemory.states.get(key) as
          | { binding: string; expiresAt: number }
          | undefined;
        if (!state || state.binding !== binding || state.expiresAt <= Date.now())
          throw original.expiredFeedCursor();
        return JSON.parse(JSON.stringify(state));
      },
    },
  };
});
vi.mock('../db/posts/postRepository', () => ({
  loadPostGateContent: gateContentLoad,
  loadPostRecords: async (ids: string[]) =>
    ids.flatMap((id) => {
      const post = sessionMemory.posts.get(id);
      return post ? [{ ...(post as object) }] : [];
    }),
}));

// --- Mock the heavy collaborators the engine calls. ---
const rankPosts = vi.fn(
  async (posts: Array<Record<string, unknown>>, _userId?: unknown, _ctx?: unknown) => {
    // Deterministic stand-in for FeedRankingService: likes ARE the score.
    for (const p of posts) {
      const stats = p.stats as { likesCount?: number } | undefined;
      p.finalScore = stats?.likesCount ?? 0;
    }
    return posts;
  },
);
vi.mock('../services/feed/FeedRankingService', () => ({
  feedRankingService: {
    rankPosts: (...args: unknown[]) => rankPosts(...(args as Parameters<typeof rankPosts>)),
  },
}));

// sliceFeed → one single-item slice per post, preserving order.
vi.mock('../services/posts/ThreadSlicingService', () => ({
  threadSlicingService: {
    sliceFeed: vi.fn(async (posts: Array<Record<string, unknown>>) => ({
      slices: posts.map((post) => ({
        _sliceKey: String(post.id),
        items: [{ post, isThreadParent: false, isThreadChild: false, isThreadLastChild: false }],
        isIncompleteThread: false,
      })),
      additionalPostIds: [],
    })),
  },
}));

// hydrateSlices / hydratePosts → passthrough. A candidate already carries `id`
// (that IS the record's id), so hydration has nothing to stamp here.
vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydrateSlices: vi.fn(async (slices: unknown[]) => slices),
    hydratePosts: vi.fn(async (posts: unknown[]) => posts),
  },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));

vi.mock('../services/feed/FeedSeenPostsService', () => ({
  feedSeenPostsService: {
    getSeenPostIds: vi.fn(async () => []),
    markPostsAsSeen: vi.fn(async () => undefined),
  },
}));

import { savedDefinition } from '../mtn/feed/definitions/presets';
import { FeedEngine } from '../mtn/feed/engine/FeedEngine';
import { FeedModuleRegistry } from '../mtn/feed/engine/FeedModuleRegistry';
import type { CandidatePost, FeedDefinition, SourceModule } from '../mtn/feed/engine/types';
import { feedCandidate } from './fixtures/feedCandidate';

const id = (n: number) => `5f${n.toString().padStart(22, '0')}`;

function makePost(n: number, overrides: Partial<CandidatePost> = {}): CandidatePost {
  return feedCandidate({
    id: id(n),
    oxyUserId: `author-${n}`,
    createdAt: new Date(2020, 0, n),
    ...overrides,
  });
}

function sourceReturning(sourceId: string, posts: CandidatePost[]): SourceModule {
  return { id: sourceId, kind: 'source', userComposable: true, gather: async () => posts };
}

/** A custom-feed shaped chronological definition over one source. */
const customDefinition: FeedDefinition = {
  id: 'custom:test',
  title: 'Custom',
  mode: 'chronological',
  sources: [{ module: 'keywords', enabled: true }],
  signals: [],
  filters: [],
};

const untargeted = makePost(1);
const spanish = makePost(2, { audienceLanguages: ['es'] });
const wordless = makePost(3, { audienceLanguages: ['zxx'] });
const everyone = makePost(4, { audienceLanguages: ['und', 'es'] });
const ownSpanish = makePost(5, { audienceLanguages: ['es'], oxyUserId: 'viewer' });
const repostOfTargeted = makePost(6, { boostOf: 'targeted-original' });
const quoteOfTargeted = makePost(7, { quoteOf: 'targeted-original' });
const repostOfOpen = makePost(8, { boostOf: 'open-original' });
const pool = [
  untargeted,
  spanish,
  wordless,
  everyone,
  ownSpanish,
  repostOfTargeted,
  quoteOfTargeted,
  repostOfOpen,
];

let registry: FeedModuleRegistry;
let engine: FeedEngine;

beforeEach(() => {
  vi.clearAllMocks();
  outsideAudience.clear();
  outsideAudience.add('targeted-original');
  collaborations.clear();
  registry = new FeedModuleRegistry();
  engine = new FeedEngine(registry);
});

function ids(items: Array<{ id?: unknown }>): string[] {
  return items.map((item) => String(item.id)).sort();
}

describe('FeedEngine — audience languages', () => {
  it('drops targeted posts, and reposts or quotes of them, for an English reader of a custom feed', async () => {
    registry.register(sourceReturning('keywords', pool));
    const result = await engine.run(
      customDefinition,
      { currentUserId: 'viewer', viewerBaseLanguages: ['en'] },
      { limit: 20 },
    );
    expect(ids(result.items)).toEqual(
      ids([untargeted, wordless, everyone, ownSpanish, repostOfOpen]),
    );
  });

  it('keeps them for a Spanish reader, except a repost of a post outside their audience', async () => {
    registry.register(sourceReturning('keywords', pool));
    const result = await engine.run(
      customDefinition,
      { currentUserId: 'viewer', viewerBaseLanguages: ['es'] },
      { limit: 20 },
    );
    expect(ids(result.items)).toEqual(
      ids([untargeted, spanish, wordless, everyone, ownSpanish, repostOfOpen]),
    );
  });

  it('keeps a targeted post the reader co-wrote, accepted, and drops one they were only invited to', async () => {
    // A shell record carries no authorship rows: the engine looks collaborations up.
    const coWrittenShell = makePost(9, { audienceLanguages: ['es'], authorship: [] });
    const accepted = makePost(10, {
      audienceLanguages: ['es'],
      authorship: [
        { oxyUserId: 'author-10', role: 'owner', status: 'accepted' },
        { oxyUserId: 'viewer', role: 'collaborator', status: 'accepted' },
      ],
    });
    const pending = makePost(11, {
      audienceLanguages: ['es'],
      authorship: [
        { oxyUserId: 'author-11', role: 'owner', status: 'accepted' },
        { oxyUserId: 'viewer', role: 'collaborator', status: 'pending' },
      ],
    });
    collaborations.add(coWrittenShell.id);
    registry.register(sourceReturning('keywords', [coWrittenShell, accepted, pending]));
    const result = await engine.run(
      customDefinition,
      { currentUserId: 'viewer', viewerBaseLanguages: ['en'] },
      { limit: 20 },
    );
    expect(ids(result.items)).toEqual(ids([coWrittenShell, accepted]));
  });

  it('filters nothing for a reader whose languages are unknown', async () => {
    registry.register(sourceReturning('keywords', pool));
    const result = await engine.run(customDefinition, { currentUserId: 'viewer' }, { limit: 20 });
    expect(ids(result.items)).toEqual(ids(pool));
  });

  it('keeps every saved post: a page the reader opened on purpose', async () => {
    registry.register({
      ...sourceReturning('saved', [spanish, repostOfTargeted]),
      audienceExempt: true,
    });
    const result = await engine.run(
      savedDefinition,
      { currentUserId: 'viewer', viewerBaseLanguages: ['en'], followingIds: [], followerIds: [] },
      { limit: 20 },
    );
    expect(ids(result.items)).toEqual(ids([spanish, repostOfTargeted]));
  });
});
