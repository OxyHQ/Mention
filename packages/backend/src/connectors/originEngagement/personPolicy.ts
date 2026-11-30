/**
 * Mention's instance policy applied to somebody an origin list names, before
 * anything is shown about them: nobody on a blocked domain, and none of our own
 * users, whose likes federate back to us and are in the local list already.
 * Decided on every request, so a newly blocked instance leaves cached pages too.
 */

import type { ExternalIdentityReference } from '@oxy.so/contracts';
import { canonicalHost } from '../../utils/federation/canonicalHost';
import { isBlockedDomain } from '../activitypub/constants';
import { isOwnDomain } from '../activitypub/ownDomain';
import { BSKY_NETWORK_DOMAIN } from '@oxy.so/federation';
import type { OriginPersonRecord } from './peopleFetch';

/** A Bridgy Fed copy of a fediverse account: `<user>.<its domain>.ap.brid.gy`. */
const BRIDGED_FEDIVERSE_SUFFIX = '.ap.brid.gy';

/** The host an actor URI or a `user@host` names, in its canonical spelling. */
function hostOf(value: string): string | undefined {
  if (value.startsWith('https://') && URL.canParse(value)) {
    return canonicalHost(new URL(value).hostname);
  }
  const at = value.lastIndexOf('@');
  return at > 0 ? canonicalHost(value.slice(at + 1)) : undefined;
}

/** The domains a bridged Bluesky name could be carrying: every dotted suffix. */
function bridgedDomains(name: string): string[] {
  if (!name.endsWith(BRIDGED_FEDIVERSE_SUFFIX)) return [];
  const labels = name.slice(0, -BRIDGED_FEDIVERSE_SUFFIX.length).split('.');
  // `alice.social.example` → `social.example`; the first label is the user.
  return labels.slice(1, -1).map((_, index) => labels.slice(index + 1).join('.'));
}

/** Every host a listed person names: their handle's, their id's, a bridged one's. */
function hostsOf(person: OriginPersonRecord): Array<string | undefined> {
  const handleHost = hostOf(person.handle);
  const name = canonicalHost(person.handle.slice(0, person.handle.lastIndexOf('@')));
  const bluesky = handleHost === BSKY_NETWORK_DOMAIN;
  return [
    handleHost,
    hostOf(person.key),
    // A Bluesky account with a domain of its own for a handle.
    ...(bluesky && name.includes('.') ? [name, ...bridgedDomains(name)] : []),
  ];
}

export function isRefusedOriginPerson(person: OriginPersonRecord): boolean {
  return hostsOf(person).some(
    (host) => host !== undefined && (isOwnDomain(host) || isBlockedDomain(host)),
  );
}

/** Whether any transport of the person Oxy holds is on a blocked domain. */
export function hasBlockedSource(sources: readonly ExternalIdentityReference[]): boolean {
  return sources.some((source) =>
    [hostOf(source.actorUri), hostOf(source.transportAcct)].some(
      (host) => host !== undefined && isBlockedDomain(host),
    ),
  );
}
