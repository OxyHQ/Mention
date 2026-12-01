import { displayNameOrHandle } from '../displayName';

describe('displayNameOrHandle', () => {
  it('reads the display name, trimmed', () => {
    expect(displayNameOrHandle('  Ada Lovelace ', 'ada')).toBe('Ada Lovelace');
  });

  it('falls back when the name is absent or blank', () => {
    expect(displayNameOrHandle(null, 'ada')).toBe('ada');
    expect(displayNameOrHandle(undefined, '@ada')).toBe('@ada');
    expect(displayNameOrHandle('   ', 'ada')).toBe('ada');
    expect(displayNameOrHandle('', 'ada')).toBe('ada');
  });
});
