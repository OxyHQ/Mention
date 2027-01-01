import { DEFAULT_LANGUAGE } from '../constants';
import { appI18n, initializeI18n, waitForLanguageReady } from '../i18n';

jest.mock('@oxy.so/core/logger', () => ({ logger: { error: jest.fn() } }));

it('finishes boot in the default language if initial setup fails', async () => {
  const init = jest.spyOn(appI18n, 'init').mockRejectedValueOnce(new Error('failed to initialize'));
  try {
    await initializeI18n('ca-ES');
    await waitForLanguageReady();
    expect(init).toHaveBeenCalledTimes(2);
    expect(appI18n.resolvedLanguage).toBe(DEFAULT_LANGUAGE);
  } finally {
    init.mockRestore();
  }
});
