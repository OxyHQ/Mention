import { showActionMenu } from '@/components/common/ActionMenu.bloom';
import { showRepostMenu } from '@/components/Feed/showRepostMenu.bloom';
import { getTrendBadge } from '@/components/trending/trendBadge';
import { appI18n, initializeI18n } from '@/lib/i18n';
import es from '@/locales/es.json';

/**
 * getTrendBadge and showRepostMenu take no `t`: each reads the app's i18n when it runs, so its
 * words follow the language the app is in then, i18next's `count` included.
 */

jest.mock('@/components/common/ActionMenu.bloom', () => ({ showActionMenu: jest.fn() }));
jest.mock('@/utils/storage', () => ({ Storage: { get: jest.fn(async () => 'en-US') } }));
jest.mock('@oxy.so/core/logger', () => ({ logger: { error: jest.fn() } }));

const now = Date.parse('2026-10-15T10:00:00Z');
const hoursAgo = (hours: number) => new Date(now - hours * 60 * 60 * 1000).toISOString();

beforeAll(async () => {
  await initializeI18n('en-US');
  // What `setLanguage`'s loader adds (Jest's vm has no `import()`, as in lib/__tests__/i18n.test.ts).
  appI18n.addResourceBundle('es-ES', 'translation', es);
});

afterAll(async () => {
  await appI18n.changeLanguage('en-US');
});

const menuLabels = () =>
  jest
    .mocked(showActionMenu)
    .mock.calls.at(-1)?.[0]
    .groups[0].map((action) => action.label);

it('writes the trend badge in the language the app is in, with its count', async () => {
  await appI18n.changeLanguage('en-US');
  expect(getTrendBadge({ status: 'hot' }, now)?.text).toBe('Hot');
  expect(getTrendBadge({ startedAt: hoursAgo(5), firstSeenAt: hoursAgo(5) }, now)?.text).toBe('5h');

  await appI18n.changeLanguage('es-ES');
  expect(getTrendBadge({ status: 'hot' }, now)?.text).toBe('Al rojo');
  expect(getTrendBadge({ startedAt: hoursAgo(5), firstSeenAt: hoursAgo(5) }, now)?.text).toBe(
    'hace 5 h',
  );
});

it('opens the repost menu in the language the app is in', async () => {
  const actions = { onRepost: jest.fn(), onQuote: jest.fn() };
  await appI18n.changeLanguage('en-US');
  showRepostMenu({ isBoosted: false, quotesDisabled: false, ...actions });
  expect(menuLabels()).toEqual(['Repost', 'Quote']);

  await appI18n.changeLanguage('es-ES');
  showRepostMenu({ isBoosted: true, quotesDisabled: false, ...actions });
  expect(menuLabels()).toEqual(['Deshacer repost', 'Citar']);
  expect(jest.mocked(showActionMenu).mock.calls.at(-1)?.[0].label).toBe('Opciones de repost');
});
