import { describe, expect, it } from 'bun:test';
import {
  getIpHashSalt,
  isRedisRuntimeConfigured,
  isQueueRedisRuntimeConfigured,
  parseRuntimeEnvironment,
  webfingerAliasDomainsOf,
} from '../config';

describe('runtime configuration', () => {
  it('keeps combined execution by default and requires Redis when splitting roles', () => {
    expect(parseRuntimeEnvironment({}).MENTION_PROCESS_ROLE).toBe('combined');
    for (const role of ['backend', 'worker']) {
      expect(() => parseRuntimeEnvironment({ MENTION_PROCESS_ROLE: role })).toThrow(
        'MENTION_PROCESS_ROLE',
      );
      expect(
        parseRuntimeEnvironment({ MENTION_PROCESS_ROLE: role, REDIS_URL: 'redis://localhost:6379' })
          .MENTION_PROCESS_ROLE,
      ).toBe(role);
    }
    expect(() => parseRuntimeEnvironment({ MENTION_PROCESS_ROLE: 'unknown' })).toThrow(
      'MENTION_PROCESS_ROLE',
    );
  });

  it('normalizes origins', () => {
    const parsed = parseRuntimeEnvironment({
      MENTION_PUBLIC_API_URL: 'https://api.example.test///',
    });

    expect(parsed.MENTION_PUBLIC_API_URL).toBe('https://api.example.test');
  });

  it('ignores a variable that is now a constant', () => {
    const parsed = parseRuntimeEnvironment({
      FEDERATION_BLOCKED_DOMAINS: 'spam.example',
      REDIS_PORT: 'not-a-number',
      FOR_YOU_DISCOVERY_GATE: 'bogus',
      MERCARIA_API_URL: 'https://mercaria.example.test',
    });
    expect(parsed.FEDERATION_BLOCKED_DOMAINS).toEqual([]);
    expect(parsed.MERCARIA_API_URL).toBeUndefined();
  });

  it.each([
    [{ FEDERATION_ENABLED: 'yes' }, 'FEDERATION_ENABLED'],
    [{ REDIS_URL: 'https://redis.example' }, 'REDIS_URL'],
    [{ MENTION_PUBLIC_API_URL: 'https://api.example/path' }, 'MENTION_PUBLIC_API_URL'],
  ])('rejects a malformed supplied value: %o', (source, expectedField) => {
    expect(() => parseRuntimeEnvironment(source)).toThrow(expectedField);
  });

  it('serves mention.org as an alias of the public web app and API by default', () => {
    const defaults = parseRuntimeEnvironment({});
    expect(defaults.MENTION_WEB_ORIGIN).toBe('https://mention.earth');
    expect(defaults.MENTION_WEB_ALIAS_ORIGINS).toEqual(['https://mention.org']);
    expect(defaults.MENTION_API_ALIAS_ORIGINS).toEqual(['https://api.mention.org']);
    // Blank is "unset", exactly like every other origin here.
    expect(
      parseRuntimeEnvironment({ MENTION_WEB_ALIAS_ORIGINS: ' ' }).MENTION_WEB_ALIAS_ORIGINS,
    ).toEqual(['https://mention.org']);

    const listed = parseRuntimeEnvironment({
      MENTION_WEB_ALIAS_ORIGINS: 'https://mention.org/, https://social.example.test',
    });
    expect(listed.MENTION_WEB_ALIAS_ORIGINS).toEqual([
      'https://mention.org',
      'https://social.example.test',
    ]);
    expect(
      parseRuntimeEnvironment({ MENTION_WEB_ALIAS_ORIGINS: 'none' }).MENTION_WEB_ALIAS_ORIGINS,
    ).toEqual([]);

    for (const value of [
      'https://mention.org/app',
      'wss://mention.org',
      'https://mention.org,https://user@social.example.test',
    ]) {
      expect(() => parseRuntimeEnvironment({ MENTION_WEB_ALIAS_ORIGINS: value })).toThrow(
        'MENTION_WEB_ALIAS_ORIGINS',
      );
    }
    // Not a URL at all: refused too (by the shared origin schema's URL parse).
    expect(() => parseRuntimeEnvironment({ MENTION_WEB_ALIAS_ORIGINS: 'mention.org' })).toThrow();
  });

  it('rejects partial credential groups', () => {
    expect(() => parseRuntimeEnvironment({ OXY_SERVICE_API_KEY: 'service-key' })).toThrow(
      'Oxy service keys are retired',
    );
    expect(() =>
      parseRuntimeEnvironment({
        FIREBASE_SERVICE_ACCOUNT_BASE64: Buffer.from('{}').toString('base64'),
      }),
    ).toThrow('FIREBASE_SERVICE_ACCOUNT_BASE64');
    expect(
      parseRuntimeEnvironment({
        FIREBASE_SERVICE_ACCOUNT_BASE64: Buffer.from('{"project_id":"p"}').toString('base64'),
      }).FIREBASE_SERVICE_ACCOUNT_BASE64,
    ).toBeTruthy();
  });

  it('detects every supported explicit Redis target', () => {
    expect(isRedisRuntimeConfigured({})).toBe(false);
    expect(isRedisRuntimeConfigured({ REDIS_URL: 'redis://localhost:6379' })).toBe(true);
    expect(isRedisRuntimeConfigured({ REDIS_URL: 'rediss://cache.example:6380' })).toBe(true);
  });

  it('gives BullMQ a Redis of its own, or the cache when it has none', () => {
    expect(isQueueRedisRuntimeConfigured({})).toBe(false);
    expect(isQueueRedisRuntimeConfigured({ QUEUE_REDIS_URL: 'redis://queue.internal:6379' })).toBe(
      true,
    );
    expect(isQueueRedisRuntimeConfigured({ REDIS_URL: 'redis://localhost:6379' })).toBe(true);
    expect(() => isQueueRedisRuntimeConfigured({ QUEUE_REDIS_URL: 'http://queue' })).toThrow();
  });

  it('prefers a dedicated IP salt and safely falls back to the former MCP key', () => {
    expect(
      getIpHashSalt({
        IP_HASH_SALT: 'dedicated-ip-salt',
        MENTION_MCP_JWT_SECRET: 'm'.repeat(32),
      }),
    ).toBe('dedicated-ip-salt');
    expect(getIpHashSalt({ MENTION_MCP_JWT_SECRET: 'm'.repeat(32) })).toBe('m'.repeat(32));
  });
});

describe('fediverse handles on a separate domain (Phase 3)', () => {
  it('is off by default: no handle domain, nobody switched, the same WebFinger domains', () => {
    const defaults = parseRuntimeEnvironment({});
    expect(defaults.FEDERATION_HANDLE_DOMAIN).toBeUndefined();
    expect(defaults.FEDERATION_HANDLE_DOMAIN_ACCOUNTS).toEqual([]);
    // Unset, the list is #2129's: every web host minus the federation domain.
    const production = ['https://mention.org', ['https://mention.earth'], 'mention.earth'] as const;
    expect(webfingerAliasDomainsOf(...production)).toEqual(['mention.org']);
    expect(webfingerAliasDomainsOf(...production, undefined)).toEqual(['mention.org']);
    expect(webfingerAliasDomainsOf(...production, defaults.FEDERATION_HANDLE_DOMAIN)).toEqual([
      'mention.org',
    ]);
    expect(webfingerAliasDomainsOf('https://mention.earth', [], 'mention.earth')).toEqual([]);
  });

  it('keeps WebFinger answering for every web host and for the handle it hands out', () => {
    // Production: mention.org is canonical, mention.earth the alias and the federation domain.
    expect(
      webfingerAliasDomainsOf('https://mention.org', ['https://mention.earth'], 'mention.earth'),
    ).toEqual(['mention.org']);
    // WebFinger answers for the handle it hands out, even off the web host list.
    expect(
      webfingerAliasDomainsOf('https://mention.earth', [], 'mention.earth', 'Mention.Org'),
    ).toEqual(['mention.org']);
    // The federation domain as handle domain adds nothing.
    expect(
      webfingerAliasDomainsOf('https://mention.earth', [], 'mention.earth', 'mention.earth'),
    ).toEqual([]);
  });
});
