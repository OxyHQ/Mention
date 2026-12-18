import { vi } from 'vitest';

// This unit fixture has public authors and no database.
vi.mock('../../services/posts/postHydration/viewerContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/posts/postHydration/viewerContext')>()),
  loadGraphPrivacy: async () => ({ privateProfileIds: new Set(), _authorPrivacyCache: new Map() }),
}));
