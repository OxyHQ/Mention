/**
 * Instance policy judges the host a name REACHES. A trailing root dot, another
 * dot character, a port or capitals reach the same server, so none of them may
 * get past a block or the "this is one of our own" test.
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../utils/oxyHelpers', () => ({ getServiceOxyClient: vi.fn() }));

import { config } from '../../config';
import { isBlockedDomain, isModerationBlockedUrl } from '../../connectors/activitypub/constants';
import { getBlockedDomainPolicy } from '../../connectors/activitypub/federationBlockPolicy';
import { isOwnActorUri, isOwnDomain } from '../../connectors/activitypub/ownDomain';
import { isRefusedOriginPerson } from '../../connectors/originEngagement/personPolicy';
import { originOfObject } from '../../connectors/originEngagement/target';
import { isRefusedFederatedProfile } from '../../connectors/profileSourcePolicy';
import { canonicalHost } from '../../utils/federation/canonicalHost';

const BLOCKED = getBlockedDomainPolicy()[0].domain;
const OWN = config.federation.domain;

const spellings = (domain: string) => [
  domain,
  `${domain}.`,
  `${domain}..`,
  `www.${domain}.`,
  domain.toUpperCase(),
  domain.replace(/\.([^.]*)$/, '。$1'),
  `${domain}:443`,
  `${domain}.:443`,
];

const person = (host: string) => ({
  key: `https://${host}/users/a`,
  handle: `a@${host}`,
  resolve: `a@${host}`,
});

describe('canonicalHost', () => {
  it('names the host a URL parser would connect to', () => {
    for (const spelling of spellings('Evil.Example')) {
      expect(canonicalHost(spelling).replace(/^www\./i, '')).toBe('evil.example');
    }
  });

  it('reads a long run of dots in the middle in one pass', () => {
    const value = `not a host${'.'.repeat(200_000)}x`;
    expect(canonicalHost(value)).toBe(value);
  });

  it.each(['', 'evil.example/path', 'a@evil.example', 'not a host'])(
    'never reads another host out of %j',
    (value) => {
      expect(canonicalHost(value)).toBe(value.toLowerCase());
    },
  );
});

describe('instance policy, however the host is spelled', () => {
  it.each(spellings(BLOCKED))('refuses the blocked %s', (spelling) => {
    expect(isBlockedDomain(spelling)).toBe(true);
    expect(isRefusedOriginPerson(person(spelling))).toBe(true);
  });

  it.each(spellings(OWN))('knows %s is ours', (spelling) => {
    expect(isOwnDomain(spelling)).toBe(true);
    expect(isBlockedDomain(spelling)).toBe(true);
    expect(isRefusedOriginPerson(person(spelling))).toBe(true);
  });

  it('refuses the same hosts in URLs and profiles', () => {
    const uri = `https://${BLOCKED}./users/a`;
    expect(isModerationBlockedUrl(uri)).toBe(true);
    expect(isOwnActorUri(`https://${OWN}./ap/users/a`)).toBe(true);
    expect(originOfObject(`${uri}/statuses/1`)).toBeUndefined();
    expect(
      isRefusedFederatedProfile({ isFederated: true, federation: { actorUri: uri } } as never),
    ).toBe(true);
  });

  it('refuses a Bluesky name carrying a blocked domain, dotted or bridged', () => {
    for (const handle of [
      `${BLOCKED}.@bsky.social`,
      `a.${BLOCKED}.ap.brid.gy.@bsky.social`,
      `${BLOCKED}@bsky.social.`,
    ]) {
      expect(isRefusedOriginPerson({ key: 'did:plc:aaa', handle, resolve: 'did:plc:aaa' })).toBe(
        true,
      );
    }
  });

  it('leaves an unrelated host alone', () => {
    expect(isBlockedDomain('unrelated.example.')).toBe(false);
    expect(isOwnDomain('unrelated.example.')).toBe(false);
  });
});
