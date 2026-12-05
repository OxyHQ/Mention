import {
  APP_DEFAULT_COLOR_PRESET,
  canUseDeckColor,
  entitledColorNames,
  isColorEntitled,
} from '@/lib/colorEntitlement';

jest.mock('@oxy.so/contracts/client', () => ({
  USER_PROFILE_COLOR_PRESETS: ['teal', 'blue', 'red', 'oxy', 'faircoin', 'mono'],
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  FREE_COLOR_NAMES: ['teal', 'blue', 'red', 'unsupported-free'],
  HANDLE_COLOR_NAMES: ['oxy', 'faircoin', 'unsupported-handle'],
  PREMIUM_COLOR_NAMES: ['mono'],
}));

describe('Mention theme colors', () => {
  it('offers the supported free presets to everyone, including the default', () => {
    expect(entitledColorNames({})).toEqual(['teal', 'blue', 'red']);
    expect(isColorEntitled(APP_DEFAULT_COLOR_PRESET, {})).toBe(true);
  });

  it('preserves canonical handle-owned presets for the matching handle', () => {
    expect(isColorEntitled('oxy', { username: '  Oxy ' })).toBe(true);
    expect(isColorEntitled('faircoin', { username: 'FairCoin' })).toBe(true);
    expect(isColorEntitled('oxy', { username: 'someone' })).toBe(false);
    expect(entitledColorNames({ username: 'unsupported-handle' })).toEqual(entitledColorNames({}));
  });

  it('excludes the retired preset from account themes and Deck', () => {
    expect(isColorEntitled('mono', { username: 'oxy' })).toBe(false);
    expect(canUseDeckColor('mono')).toBe(false);
    expect(canUseDeckColor('blue')).toBe(true);
  });
});
