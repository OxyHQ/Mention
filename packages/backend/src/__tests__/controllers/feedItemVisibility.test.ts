import { adultSafetyFixture } from '../helpers/adultSafety';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  loadPost: vi.fn(),
  repairVideoOnView: vi.fn(),
}));

vi.mock('../../connectors/atproto/AtprotoConnector', () => ({
  atprotoConnector: { repairVideoOnView: hoisted.repairVideoOnView },
}));
vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));
vi.mock('../../services/posts/postDetailCache', () => ({
  getOrLoadPostRecord: (id: string) => hoisted.loadPost(id),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: vi.fn(() => undefined),
  callerOxyUser: vi.fn(() => undefined),
  callerAccountAccess: vi.fn(() => undefined),
}));
vi.mock('../../utils/privacyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/privacyHelpers')>()),
  resolveViewerPrivacyAndGraph: vi.fn(async () => undefined),
}));

import { feedController } from '../../controllers/feed.controller';
import { postHydrationService } from '../../services/posts/PostHydrationService';

function request(id: string) {
  return {
    params: { id },
    user: undefined,
    query: {},
    headers: {},
    acceptsLanguages: () => [] as string[],
  };
}

function response() {
  const res = { statusCode: 200, body: undefined as unknown, headersSent: false } as {
    statusCode: number;
    body: unknown;
    status: (c: number) => typeof res;
    json: (b: unknown) => typeof res;
  };
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b: unknown) => {
    res.body = b;
    return res;
  };
  return res;
}

describe('GET /feed/item/:id visibility', () => {
  const videoPost = {
    id: 'p-1',
    status: 'published',
    federation: {
      activityId: 'at://did:plc:abcdefghijklmnopqrstuvwx/app.bsky.feed.post/record',
    },
  };

  beforeEach(() => {
    hoisted.loadPost.mockReset();
    hoisted.repairVideoOnView.mockClear();
  });

  it('answers 404, never an empty 200, for a post the viewer may not read', async () => {
    hoisted.loadPost.mockResolvedValue({ ...videoPost, id: 'draft-1', status: 'draft' });
    vi.spyOn(feedController, 'transformPostsWithProfiles' as never).mockResolvedValue([] as never);
    const res = response();
    await feedController.getFeedItemById(request('draft-1') as never, res as never);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Post not found' });
    expect(hoisted.repairVideoOnView).not.toHaveBeenCalled();
  });

  it('answers the same 404 for a post that does not exist, so the two cannot be told apart', async () => {
    hoisted.loadPost.mockResolvedValue(null);
    const res = response();
    await feedController.getFeedItemById(request('missing') as never, res as never);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Post not found' });
  });

  it('answers the hydrated post and offers a readable Bluesky post for repair', async () => {
    hoisted.loadPost.mockResolvedValue(videoPost);
    vi.spyOn(feedController, 'transformPostsWithProfiles' as never).mockResolvedValue([
      { id: 'p-1' },
    ] as never);
    const res = response();
    await feedController.getFeedItemById(request('p-1') as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ id: 'p-1' });
    expect(hoisted.repairVideoOnView).toHaveBeenCalledExactlyOnceWith(videoPost);
  });

  it('answers a crawler without offering its view for repair', async () => {
    hoisted.loadPost.mockResolvedValue(videoPost);
    vi.spyOn(feedController, 'transformPostsWithProfiles' as never).mockResolvedValue([
      { id: 'p-1' },
    ] as never);
    const req = { ...request('p-1'), headers: { 'user-agent': 'Googlebot/2.1' } };
    const res = response();
    await feedController.getFeedItemById(req as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(hoisted.repairVideoOnView).not.toHaveBeenCalled();
  });

  it('passes the guest language through to hydration on the feed item route', async () => {
    vi.restoreAllMocks();
    hoisted.loadPost.mockResolvedValue({ id: 'p-1', status: 'published' });
    const hydrate = vi.spyOn(postHydrationService, 'hydratePosts').mockResolvedValue([]);
    const req = { ...request('p-1'), acceptsLanguages: () => ['en-US', 'es'] };
    await feedController.getFeedItemById(req as never, response() as never);
    expect(hydrate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ requestLanguages: { accepted: ['en-US', 'es'] } }),
    );
  });

  it('answers 500, not 404, when hydrating a readable post fails', async () => {
    hoisted.loadPost.mockResolvedValue({ id: 'p-2', status: 'published' });
    vi.restoreAllMocks();
    vi.spyOn(postHydrationService, 'hydratePosts').mockRejectedValue(
      new Error('quote count query failed'),
    );
    const res = response();
    await feedController.getFeedItemById(request('p-2') as never, res as never);
    expect(res.statusCode).toBe(500);
  });

  it('still answers the lists timeline with an empty page when hydration fails, as before', async () => {
    vi.restoreAllMocks();
    vi.spyOn(postHydrationService, 'hydratePosts').mockRejectedValue(new Error('boom'));
    await expect(feedController.transformPostsWithProfiles([{ id: 'x' }])).resolves.toEqual([]);
  });
});
