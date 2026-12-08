import { describe, expect, it } from 'vitest';
import { PROFILE_SUBPATHS, isProfileSubpath } from '@mention/shared-types/profileUrls';

describe('PROFILE_SUBPATHS', () => {
  it('names the posts tab', () => {
    expect(PROFILE_SUBPATHS).toContain('posts');
    expect(isProfileSubpath('posts')).toBe(true);
  });

  it('refuses a segment no screen answers', () => {
    expect(isProfileSubpath('zzz')).toBe(false);
  });
});
