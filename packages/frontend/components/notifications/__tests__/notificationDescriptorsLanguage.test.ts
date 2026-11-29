import { appI18n, initializeI18n } from '@/lib/i18n';
import es from '@/locales/es.json';
import { getDescriptor } from '../notificationDescriptors';

/**
 * A notification's action phrase takes no `t`: it reads the app's i18n when the row asks for it,
 * so it is in the language the app is in at that moment.
 */

jest.mock('@/utils/storage', () => ({ Storage: { get: jest.fn(async () => 'en-US') } }));
jest.mock('@oxy.so/core/logger', () => ({ logger: { error: jest.fn() } }));

beforeAll(async () => {
  await initializeI18n('en-US');
  // What `setLanguage`'s loader adds (Jest's vm has no `import()`, as in lib/__tests__/i18n.test.ts).
  appI18n.addResourceBundle('es-ES', 'translation', es);
});

afterAll(async () => {
  await appI18n.changeLanguage('en-US');
});

it('says the action in the language the app is in when it is asked', async () => {
  await appI18n.changeLanguage('en-US');
  expect(getDescriptor('like').actionPhrase()).toBe('liked your post');
  expect(getDescriptor('follow').actionPhrase()).toBe(appI18n.t('notification.action.follow'));

  await appI18n.changeLanguage('es-ES');
  expect(getDescriptor('like').actionPhrase()).toBe('le dio me gusta a tu publicación');
  expect(getDescriptor('follow').actionPhrase()).toBe(appI18n.t('notification.action.follow'));
});

it('keeps the default phrase for a type it does not know', async () => {
  await appI18n.changeLanguage('en-US');
  expect(getDescriptor('not-a-type').actionPhrase()).toBe(
    appI18n.t('notification.action.default', { defaultValue: 'interacted with your content' }),
  );
});
