import { describe, expect, it } from 'vitest';
import { parseRuntimeEnvironment, RUNTIME_ENVIRONMENT_KEYS } from '../config';

/**
 * Production's task environment is `NODE_ENV` and its secrets. Everything else
 * is a constant, so what it was is pinned here: a change to one of these values
 * is a change to production, and shows up as a diff of this file.
 */
describe('the environment the backend reads', () => {
  it('names only secrets, stores and deployment identity', () => {
    expect([...RUNTIME_ENVIRONMENT_KEYS].sort()).toEqual(
      [
        'ACTOR_DOMAIN',
        'ATPROTO_PDS_ADMIN_PASSWORD',
        'BLOOM_EDGE_KEY',
        'BOOST_PEABLE_WEBHOOK_SECRET',
        'CLOUDFLARE_PURGE_TOKEN',
        'CROWDSOURCE_WEBHOOK_SECRET',
        'CROWDSOURCE_WEBHOOK_SECRET_PREVIOUS',
        'DATABASE_URL',
        'FEDERATION_ALSO_KNOWN_AS_DOMAIN',
        'FEDERATION_DOMAIN',
        'FEDERATION_ENABLED',
        'FEDERATION_MOVED_TO_ACCOUNTS',
        'FEDERATION_MOVED_TO_DOMAIN',
        'FIREBASE_SERVICE_ACCOUNT_BASE64',
        'GIF_MEDIA_PROXY_SECRET',
        'IP_HASH_SALT',
        'KLIPY_APP_KEY',
        'MENTION_API_ORIGIN',
        'MENTION_MCP_JWT_SECRET',
        'MENTION_MCP_PUBLIC_URL',
        'MENTION_OXY_CLIENT_ID',
        'MENTION_PRIVATE_KEY',
        'MENTION_PROCESS_ROLE',
        'MENTION_PUBLIC_API_URL',
        'MENTION_SERVICE_APPLICATION_ID',
        'MENTION_SHELL_ACCESS_KEY',
        'MENTION_WEB_ALIAS_ORIGINS',
        'MENTION_WEB_ORIGIN',
        'META_GRAPH_ACCESS_TOKEN',
        'META_IG_BUSINESS_ACCOUNT_ID',
        'NODE_ENV',
        'ORIGIN_COUNTRY_KEY',
        'OXY_SERVICE_API_KEY',
        'OXY_SERVICE_API_SECRET',
        'PORT',
        'OXY_FILES_WEBHOOK_SECRET',
        'OXY_FILES_WEBHOOK_SECRET_PREVIOUS',
        'QUEUE_REDIS_URL',
        'REDIS_URL',
        'TIPS_PEABLE_WEBHOOK_SECRET',
        'WEB_SHELL_ORIGIN',
      ].sort(),
    );
  });

  it('is complete for production with NODE_ENV alone', () => {
    const production = parseRuntimeEnvironment({ NODE_ENV: 'production' });
    expect(production).toMatchObject({
      PORT: 3_000,
      MENTION_WEB_ORIGIN: 'https://mention.org',
      MENTION_WEB_ALIAS_ORIGINS: ['https://mention.earth'],
      // The media URLs it writes are on mention.org's API host: api.mention.earth is retired on 2027-01-01.
      MENTION_PUBLIC_API_URL: 'https://api.mention.org',
      // The main service is the canonical fediverse identity: mention.org, listing the moved mention.earth actors.
      FEDERATION_DOMAIN: 'mention.org',
      FEDERATION_ALSO_KNOWN_AS_DOMAIN: 'mention.earth',
      FEDERATION_MOVED_TO_ACCOUNTS: [],
      OXY_API_URL: 'https://api.oxy.so',
      WEB_SHELL_ORIGIN: 'https://shell.mention.earth',
      EDGE_CACHE_PURGE_ENABLED: true,
      MOVE_APPLICATION_ID: expect.stringMatching(/^[0-9a-f]{24}$/),
    });
  });

  it('keeps production’s rollout switches at the values it ran with', () => {
    expect(parseRuntimeEnvironment({ NODE_ENV: 'production' })).toMatchObject({
      FEDERATION_DISCOVERY_ADMISSION: 'enforce',
      FEDERATION_FOLLOWED_POLL_BACKOFF: 'shadow',
      FEDERATION_PROFILE_VIEW_POLICY: 'shadow',
      FEDERATION_SIGNATURE_POLICY: 'report',
      FEDERATION_IMPORT_QUALITY: 'enforce',
      FEDERATION_IMPORT_ADMISSION: 'shadow',
      FEDERATION_ORIGIN_TOTALS: 'enforce',
      FEDERATION_ORIGIN_TOTALS_DISPLAY: 'on',
      FEDERATION_ORIGIN_PEOPLE: 'off',
      FEDERATION_ORIGIN_CHANGES: 'off',
      FEDERATION_FOLLOW_SYNC: 'off',
      FEDERATION_INBOUND_GATE: 'shadow',
      QUALITY_STORE: 'off',
      QUALITY_ACCOUNT_REVIEW: true,
      QUALITY_SIGNALS: 'off',
      QUALITY_FEEDBACK: 'enforce',
      QUEUE_ADMISSION_MODE: 'shadow',
      MENTION_GOLD_ETHOS_CHECK_ENABLED: true,
      INSTAGRAM_GRAPH_ENABLED: false,
    });
  });

  it.each(['BOOST_ENABLED', 'BOOST_LABEL_ENABLED'])('reads no %s override', (name) => {
    expect(parseRuntimeEnvironment({ [name]: 'true' })).not.toHaveProperty(name);
  });

  it('sells paid Boost on the Oxy merchant, whatever a task names', () => {
    expect(
      parseRuntimeEnvironment({
        NODE_ENV: 'production',
        BOOST_PEABLE_MERCHANT_ID: 'merch_from_a_task',
        BOOST_PEABLE_MODE: 'test',
      }),
    ).toMatchObject({
      BOOST_PEABLE_MERCHANT_ID: 'merch_e78538355d2d3c5be4da912a',
      BOOST_PEABLE_PRODUCT_ID: 'prod_05c6f7dabe677bc9833e5b88',
      BOOST_PEABLE_MODE: 'live',
      BOOST_PEABLE_RETURN_URL: 'https://mention.org/',
      BOOST_PEABLE_TAX_CODE: 'txcd_10000000',
      BOOST_TERMS_VERSION: '2026-12-31',
    });
  });

  it('gives no movedTo to the main service', () => {
    expect(
      parseRuntimeEnvironment({ NODE_ENV: 'production' }).FEDERATION_MOVED_TO_DOMAIN,
    ).toBeUndefined();
  });

  it('gives the read-only mention.earth identity the Move to mention.org and no alias', () => {
    const old = parseRuntimeEnvironment({
      NODE_ENV: 'production',
      FEDERATION_DOMAIN: 'mention.earth',
      ACTOR_DOMAIN: 'mention.earth',
    });
    expect(old.FEDERATION_DOMAIN).toBe('mention.earth');
    expect(old.FEDERATION_MOVED_TO_DOMAIN).toBe('mention.org');
    expect(old.FEDERATION_MOVED_TO_ACCOUNTS).toBe('all');
    expect(old.FEDERATION_ALSO_KNOWN_AS_DOMAIN).toBeUndefined();
  });

  it('gives the mention.org identity its own domains and not the old identity’s Move', () => {
    const identity = parseRuntimeEnvironment({
      NODE_ENV: 'production',
      FEDERATION_DOMAIN: 'mention.org',
      ACTOR_DOMAIN: 'mention.org',
      MENTION_WEB_ORIGIN: 'https://mention.org',
      MENTION_WEB_ALIAS_ORIGINS: 'https://mention.earth',
      MENTION_PUBLIC_API_URL: 'https://api.mention.org',
      FEDERATION_ALSO_KNOWN_AS_DOMAIN: 'mention.earth',
    });
    expect(identity.FEDERATION_DOMAIN).toBe('mention.org');
    expect(identity.FEDERATION_MOVED_TO_DOMAIN).toBeUndefined();
    expect(identity.FEDERATION_MOVED_TO_ACCOUNTS).toEqual([]);
    expect(identity.MENTION_PUBLIC_API_URL).toBe('https://api.mention.org');
  });

  it('leaves development and tests on the neutral defaults', () => {
    const development = parseRuntimeEnvironment({ NODE_ENV: 'development' });
    expect(development.PORT).toBe(4_110);
    // docker-compose.yml runs the image in development and names the port it maps.
    expect(parseRuntimeEnvironment({ PORT: '3000' }).PORT).toBe(3_000);
    expect(development.MENTION_WEB_ORIGIN).toBe('https://mention.earth');
    expect(development.FEDERATION_MOVED_TO_DOMAIN).toBeUndefined();
    expect(development.EDGE_CACHE_PURGE_ENABLED).toBe(false);
  });
});
