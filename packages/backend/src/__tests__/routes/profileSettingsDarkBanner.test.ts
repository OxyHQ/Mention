/**
 * The profile banner has two files: the light one (`profileHeaderImage`, also the
 * ActivityPub actor's `image`) and the one dark mode shows (`profileHeaderImageDark`).
 * The route writes each as its own field, makes a newly set file public so an
 * anonymous `<img>` can load it, and federates only the light banner's changes.
 */

import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TEST_USER = 'user-dark-banner';
const mocks = vi.hoisted(() => ({
  ensureProfileMediaPublic: vi.fn(),
  federateAsResolvedActor: vi.fn(),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  ensureProfileMediaPublic: mocks.ensureProfileMediaPublic,
}));
vi.mock('../../connectors/outboundFederation', () => ({
  federateAsResolvedActor: mocks.federateAsResolvedActor,
}));

const captured: Array<{ set?: Record<string, unknown>; unset?: Record<string, unknown> }> = [];

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  requireOxyAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: { id: string }; accessToken?: string }).user = {
      id: TEST_USER,
    };
    (req as express.Request & { accessToken?: string }).accessToken = 'test-token';
    next();
  },
  getRequiredOxyUserId: (req: express.Request & { user?: { id: string } }) => req.user?.id ?? '',
}));

// The repository is the seam: this suite's subject is which VALUES the route
// hands it (the dotted paths' persistence is `db/userSettingsRepository.test.ts`).
vi.mock('../../db/userProfile/userSettingsRepository', () => ({
  ensureUserSettings: () => Promise.resolve({ oxyUserId: TEST_USER }),
  loadUserSettings: () => Promise.resolve({ oxyUserId: TEST_USER }),
  updateUserSettings: (
    _oxyUserId: string,
    update: { set?: Record<string, unknown>; unset?: Record<string, unknown> },
  ) => {
    captured.push(update);
    return Promise.resolve({ oxyUserId: TEST_USER });
  },
  UnknownSettingsPathError: class UnknownSettingsPathError extends Error {},
}));
vi.mock('../../utils/userSettings', () => ({
  ensureUserSettings: () => Promise.resolve({ oxyUserId: TEST_USER }),
  buildSettingsResponseForViewer: (doc: unknown) => doc,
}));
vi.mock('../../utils/syraPodcast', () => ({ syraClient: {} }));

import profileSettingsRoutes from '../../routes/profileSettings';

const app = express();
app.use(express.json());
app.use('/profile', profileSettingsRoutes);

describe('PUT /profile/settings and the dark banner', () => {
  beforeEach(() => {
    captured.length = 0;
    vi.clearAllMocks();
    mocks.ensureProfileMediaPublic.mockResolvedValue(undefined);
  });

  it('stores the dark banner on its own field, makes it public and federates nothing', async () => {
    await request(app)
      .put('/profile/settings')
      .send({ profileHeaderImageDark: ' dark-file ' })
      .expect(200);

    expect(captured).toHaveLength(1);
    expect(captured[0]?.set).toEqual({ profileHeaderImageDark: 'dark-file' });
    expect(captured[0]?.unset).toBeUndefined();
    expect(mocks.ensureProfileMediaPublic).toHaveBeenCalledTimes(1);
    expect(mocks.ensureProfileMediaPublic).toHaveBeenCalledWith('test-token', 'dark-file');
    // ActivityPub's `image` is the light banner alone: a dark change is not an actor change.
    expect(mocks.federateAsResolvedActor).not.toHaveBeenCalled();
  });

  it.each([['' as string | null], [null]])(
    'removes the dark banner when sent %j',
    async (value) => {
      await request(app)
        .put('/profile/settings')
        .send({ profileHeaderImageDark: value })
        .expect(200);

      expect(captured[0]?.unset).toEqual({ profileHeaderImageDark: '' });
      expect(captured[0]?.set).toBeUndefined();
      expect(mocks.ensureProfileMediaPublic).not.toHaveBeenCalled();
      expect(mocks.federateAsResolvedActor).not.toHaveBeenCalled();
    },
  );

  it('leaves the dark banner alone when the request names only the light one', async () => {
    await request(app)
      .put('/profile/settings')
      .send({ profileHeaderImage: 'light-file' })
      .expect(200);

    expect(captured[0]?.set).toEqual({ profileHeaderImage: 'light-file' });
    expect(captured[0]?.unset).toBeUndefined();
    expect(mocks.federateAsResolvedActor).toHaveBeenCalledTimes(1);
  });

  it('sets both banners together, promoting a shared file once and federating the light change', async () => {
    await request(app)
      .put('/profile/settings')
      .send({ profileHeaderImage: 'same-file', profileHeaderImageDark: 'same-file' })
      .expect(200);

    expect(captured[0]?.set).toEqual({
      profileHeaderImage: 'same-file',
      profileHeaderImageDark: 'same-file',
    });
    expect(mocks.ensureProfileMediaPublic).toHaveBeenCalledTimes(1);
    expect(mocks.federateAsResolvedActor).toHaveBeenCalledTimes(1);
  });
});
