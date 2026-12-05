import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROFILE_SUBPATHS, isProfileSubpath } from '@mention/shared-types/profileUrls';

const USERNAME_DIR = join(__dirname, '../../../frontend/app/(app)/[username]');

describe('PROFILE_SUBPATHS', () => {
  it("names every screen under the app's [username] route", () => {
    const screens = readdirSync(USERNAME_DIR, { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('_') && entry.name !== '__tests__')
      .map((entry) => entry.name.replace(/\.(bloom|tsx?)$/, ''))
      .filter((name) => name !== 'index');
    for (const screen of new Set(screens)) expect(isProfileSubpath(screen), screen).toBe(true);
    expect(PROFILE_SUBPATHS).toContain('posts');
  });

  it('refuses a segment no screen answers', () => {
    expect(isProfileSubpath('zzz')).toBe(false);
  });
});
