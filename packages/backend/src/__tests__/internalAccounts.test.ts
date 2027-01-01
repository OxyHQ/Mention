import { describe, expect, it } from 'bun:test';
import {
  INTERNAL_ROBOTS_HEADER,
  INTERNAL_TEST_HANDLES,
  isInternalTestHandle,
} from '../services/webshell/internalAccounts';

describe('internal test accounts', () => {
  it('are @test and @test123 and no other', () => {
    expect([...INTERNAL_TEST_HANDLES].sort()).toEqual(['test', 'test123']);
  });

  it.each(['test', 'test123', 'TEST', 'Test123', 'tEsT123', '@test', '@Test123', ' test '])(
    'recognises %p',
    (handle) => {
      expect(isInternalTestHandle(handle)).toBe(true);
    },
  );

  it.each([
    'nate',
    'tester',
    'test1',
    'test1234',
    'test12',
    'mytest',
    'test_123',
    'test-123',
    'atest',
    'test@mastodon.social',
    'test123@example.social',
    '',
    '@',
  ])('does not take %p for one', (handle) => {
    expect(isInternalTestHandle(handle)).toBe(false);
  });

  it('is false for a missing handle', () => {
    expect(isInternalTestHandle(undefined)).toBe(false);
    expect(isInternalTestHandle(null)).toBe(false);
  });

  it('is served noindex,follow', () => {
    expect(INTERNAL_ROBOTS_HEADER).toBe('noindex, follow');
  });
});
