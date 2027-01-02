import {
  LIVE_ROOM_CATEGORIES,
  LIVE_ROOM_LANGUAGES,
  liveRoomListFilters,
  viewerRoomLanguage,
} from '../liveRoomFilters';

jest.mock('@/config', () => ({ SYRA_API_URL: 'https://api.syra.fm/api' }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { createLinkedClient: () => ({ client: {} }) },
}));

describe('viewerRoomLanguage', () => {
  it.each([
    ['es', 'es'],
    ['es-MX', 'es'],
    ['pt_BR', 'pt'],
    ['EN-us', 'en'],
    ['fil-PH', 'fil'],
  ])('reads %s as %s', (appLanguage, expected) => {
    expect(viewerRoomLanguage(appLanguage)).toBe(expected);
  });

  it.each([undefined, null, '', '   ', '1', 'x'])('has no language for %j', (appLanguage) => {
    expect(viewerRoomLanguage(appLanguage)).toBeUndefined();
  });
});

describe('liveRoomListFilters', () => {
  it('always ranks by trending and prefers the viewer language, filtering nothing unpicked', () => {
    expect(liveRoomListFilters({ category: null, language: null }, 'es-ES')).toEqual({
      sort: 'trending',
      preferLanguage: 'es',
    });
  });

  it('adds the picked category and language on top', () => {
    expect(liveRoomListFilters({ category: 'news', language: 'en' }, 'es')).toEqual({
      sort: 'trending',
      category: 'news',
      language: 'en',
      preferLanguage: 'es',
    });
  });

  it('sends no ranking hint for a language it cannot read', () => {
    expect(liveRoomListFilters({ category: null, language: null }, '')).toEqual({
      sort: 'trending',
    });
  });
});

describe('the filter choices', () => {
  it('offer every category Syra knows and a language per app locale', () => {
    expect(LIVE_ROOM_CATEGORIES).toHaveLength(11);
    expect(LIVE_ROOM_LANGUAGES.map((l) => l.code).sort()).toEqual([
      'ar',
      'bn',
      'ca',
      'de',
      'en',
      'es',
      'fr',
      'hi',
      'id',
      'it',
      'ja',
      'pt',
      'ru',
      'tr',
      'zh',
    ]);
  });
});
