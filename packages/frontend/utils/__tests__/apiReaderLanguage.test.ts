const mockLocale: { resolvedLanguage?: string } = {};
const mockLinkedGet = jest.fn();

jest.mock('@/lib/i18n', () => ({
  __esModule: true,
  default: {
    get resolvedLanguage() {
      return mockLocale.resolvedLanguage;
    },
  },
}));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    createLinkedClient: () => ({
      client: { get: (...args: unknown[]) => mockLinkedGet(...args) },
    }),
  },
}));
jest.mock('@/config', () => ({ API_URL: 'https://api.mention.test' }));

import { authenticatedClient, publicClient } from '../api';

it('uses the default guest locale before boot and reads the current locale on later requests', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('{}'));
  try {
    await publicClient.get('/feed/mtn');
    expect(new Headers(fetchMock.mock.lastCall?.[1]?.headers).get('Accept-Language')).toBe('en-US');

    mockLocale.resolvedLanguage = 'es-ES';
    await publicClient.get('/feed/mtn');
    expect(new Headers(fetchMock.mock.lastCall?.[1]?.headers).get('Accept-Language')).toBe('es-ES');
    await authenticatedClient.get('/feed/item/example');
    expect(mockLinkedGet).toHaveBeenLastCalledWith('/feed/item/example', {
      headers: { 'Accept-Language': 'es-ES' },
    });
  } finally {
    delete mockLocale.resolvedLanguage;
    fetchMock.mockRestore();
  }
});
