import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** A link to one of our posts is stored as a quote of it: real rows, through the real write path. */

vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async () => []) },
  resolveUserSummaries: vi.fn(async () => new Map()),
}));
vi.mock('../../services/posts/PostRecentReplierService', () => ({
  recordRecentReplierForPost: vi.fn(async () => undefined),
}));
vi.mock('../../services/posts/postEnrichment', () => ({ enrichIngestedPosts: vi.fn() }));
const { publicationPolicies } = vi.hoisted(() => ({ publicationPolicies: vi.fn() }));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: { publicationPolicies } }),
}));
vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));

import { PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres } from '../../db/postgres';
import type { PostRecord } from '../../db/posts/postRecord';
import { quoteAfterEdit } from '../../services/posts/linkedPostQuote';
import { postCreationService } from '../../services/posts/PostCreationService';
import { OWN_POST_HOSTS } from '../../utils/ownPostLinks';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('linked-post-quote');
const AUTHOR = scope.user('writer');
const link = (id: string) => `https://${OWN_POST_HOSTS[0]}/p/${id}`;

async function publish(
  text: string,
  overrides: Partial<Parameters<typeof postCreationService.create>[0]> = {},
): Promise<PostRecord> {
  const created = await postCreationService.create({
    oxyUserId: AUTHOR,
    content: { text },
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    skipNotifications: true,
    skipSocketEmit: true,
    skipFederation: true,
    ...overrides,
  });
  const stored = await readPost(created.id);
  if (!stored) throw new Error('the post was not stored');
  return stored;
}

beforeAll(() => connectPostgres());
beforeEach(() => {
  publicationPolicies.mockImplementation(
    async ({ authorAccountIds }: { authorAccountIds: string[] }) => ({
      items: authorAccountIds.map((authorAccountId) => ({
        authorAccountId,
        policy: {
          publicationAllowed: true,
          requiredAudience: null,
          collaborationAllowed: true,
          federationAllowed: true,
          policyVersion: '2',
        },
      })),
    }),
  );
});
afterEach(() => clearServiceScope(scope));
afterAll(() => closePostgres());

describe('creating a post that links to one of ours', () => {
  it('stores the linked post as its quote and keeps the body as written', async () => {
    const target = await seedPost(scope);
    const text = `worth reading ${link(target.id)}`;
    const post = await publish(text);
    expect(post.quoteOf).toBe(target.id);
    expect(post.type).toBe(PostType.QUOTE);
    expect(post.content.variants?.[0]?.text).toBe(text);
  });

  it('takes the first linked post that may be quoted', async () => {
    const hidden = await seedPost(scope, { visibility: PostVisibility.PRIVATE });
    const closed = await seedPost(scope, { quotesDisabled: true });
    const open = await seedPost(scope);
    const post = await publish([hidden.id, closed.id, open.id].map(link).join(' '));
    expect(post.quoteOf).toBe(open.id);
  });

  it('leaves a link to a post that is missing, hidden, a draft or closed to quotes a link', async () => {
    const targets = [
      await seedPost(scope, { visibility: PostVisibility.FOLLOWERS_ONLY }),
      await seedPost(scope, { status: 'draft' }),
      await seedPost(scope, { quotesDisabled: true }),
    ];
    const post = await publish([...targets.map((row) => row.id), 'missing'].map(link).join(' '));
    expect(post.quoteOf).toBeNull();
    expect(post.type).toBe(PostType.TEXT);
  });

  it('never replaces the quote the author chose', async () => {
    const chosen = await seedPost(scope);
    const linked = await seedPost(scope);
    const post = await publish(`and ${link(linked.id)}`, { quoteOf: chosen.id });
    expect(post.quoteOf).toBe(chosen.id);
  });
});

describe('editing', () => {
  const body = (text: string) => ({ variants: [{ source: 'author' as const, text }] });

  it('follows the links of the new body when the quote came from a link', async () => {
    const first = await seedPost(scope);
    const second = await seedPost(scope);
    const post = { id: 'p', boostOf: null, quoteOf: first.id, content: body(link(first.id)) };
    expect(await quoteAfterEdit(post, body(`typo fixed ${link(first.id)}`))).toBe(first.id);
    expect(await quoteAfterEdit(post, body(link(second.id)))).toBe(second.id);
    expect(await quoteAfterEdit(post, body('no link'))).toBeNull();
  });

  it('keeps a chosen quote, and adds one to a post that had none', async () => {
    const target = await seedPost(scope);
    const chosen = { id: 'p', boostOf: null, quoteOf: 'chosen', content: body('look') };
    expect(await quoteAfterEdit(chosen, body(link(target.id)))).toBe('chosen');
    const plain = { ...chosen, quoteOf: null };
    expect(await quoteAfterEdit(plain, body(link(target.id)))).toBe(target.id);
  });

  it('never quotes the post itself', async () => {
    const target = await seedPost(scope);
    const post = { id: target.id, boostOf: null, quoteOf: null, content: body('me') };
    expect(await quoteAfterEdit(post, body(link(target.id)))).toBeNull();
  });
});
