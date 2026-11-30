import type { HydratedPost } from '@mention/shared-types';
import es from '@/locales/es.json';
import { appI18n, initializeI18n } from '@/lib/i18n';
import { confirmAndCancel } from '../ScheduledPostsList';
import { confirmAndDeleteServerDraft, confirmAndPublishDraft } from '../serverDraftActions';

/**
 * The confirm-and-act helpers take no `t`: each reads the app's i18n when it runs, so what it
 * says follows the language the app is in at that moment, not one fixed when the module loaded.
 */

const mockConfirm = jest.fn();
const mockToast = jest.fn();
jest.mock('@/utils/alerts', () => ({
  confirmDialog: (...args: unknown[]) => mockConfirm(...args),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: (...args: unknown[]) => mockToast(...args),
}));
jest.mock('@oxy.so/core/logger', () => ({
  logger: { error: jest.fn() },
  createLogger: () => ({ error: jest.fn() }),
}));
jest.mock('@/utils/storage', () => ({ Storage: { get: jest.fn(async () => 'en-US') } }));
// ScheduledPostsList's own UI, which these helpers never draw.
jest.mock('@oxy.so/bloom/loading', () => ({
  ...jest.requireActual('@oxy.so/bloom/loading'),
  Loading: () => null,
}));
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: () => null,
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ FeedSkeleton: () => null }));

const post = { id: 'post-1', scheduledFor: '2099-01-01T00:00:00.000Z' } as unknown as HydratedPost;

beforeAll(async () => {
  await initializeI18n('en-US');
  // What `setLanguage`'s loader adds (Jest's vm has no `import()`, as in lib/__tests__/i18n.test.ts).
  appI18n.addResourceBundle('es-ES', 'translation', es);
});

beforeEach(() => {
  mockConfirm.mockReset().mockResolvedValue(true);
  mockToast.mockReset();
});

afterAll(async () => {
  await appI18n.changeLanguage('en-US');
});

const asked = () => mockConfirm.mock.calls.at(-1)?.[0] as { title: string; cancelText: string };

it('asks in the language the app is in when it runs', async () => {
  await appI18n.changeLanguage('en-US');
  await confirmAndPublishDraft({ post, onPublish: async () => {} });
  expect(asked()).toMatchObject({ title: 'Publish draft', cancelText: 'Cancel' });
  expect(mockToast).toHaveBeenLastCalledWith('Draft published', { type: 'success' });

  await appI18n.changeLanguage('es-ES');
  await confirmAndPublishDraft({ post, onPublish: async () => {} });
  expect(asked()).toMatchObject({ title: 'Publicar borrador', cancelText: 'Cancelar' });

  await confirmAndDeleteServerDraft({ post, onDelete: async () => {} });
  expect(asked().title).toBe('Eliminar borrador');

  await confirmAndCancel({ post, onCancel: async () => {} });
  expect(asked().title).toBe('Cancelar publicación programada');
});

it('keeps i18next defaults for a key a catalog lacks', async () => {
  await appI18n.changeLanguage('en-US');
  const bundle = appI18n.getResourceBundle('en-US', 'translation') as Record<string, unknown>;
  const compose = bundle.compose as { serverDrafts: Record<string, string> };
  const saved = compose.serverDrafts.publishTitle;
  delete compose.serverDrafts.publishTitle;
  try {
    await confirmAndPublishDraft({ post, onPublish: async () => {} });
    expect(asked().title).toBe('Publish draft');
  } finally {
    compose.serverDrafts.publishTitle = saved;
  }
});
