import {
  FEDERATION_NETWORKS,
  federatedUsernameFromUpstreamUrl,
  parseUpstreamProfileUrl,
  upstreamProfileUrl,
} from '@oxy.so/federation';
import { normalizeFederatedAcct } from '@mention/shared-types/federation';
import { mirroredNetworkDomain, networkUrlOf } from './mirrorTransports';

/**
 * The handle a mention kept as a link to its source profile opens.
 *
 * An imported mention whose account Mention does not hold yet is stored as a link
 * to the profile it pointed at, `[@@bots@x.com](https://x.com/bots)`: the link is
 * what a later read resolves it from, so the body keeps it. A reader, though, is
 * sent to the account's page here, `/@bots@x.com`, never to an address that
 * carries the link in its query (the retired `/mention?uri=`): the hydrated body
 * points the mention at its handle (`[@@bots@x.com](bots@x.com)`, the form a
 * resolved mention takes), and the profile page resolves it, or says there is
 * nobody by that handle.
 *
 * Purely syntactic, like the upstream-URL readers it uses: nothing is fetched.
 */

/** One `user@host` acct as a profile route takes it: lowercase, a dotted host. */
const ACCT = /^[a-z0-9_][a-z0-9_.-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

/** A profile page that names its account in its path: `/@user`, or `/@user@host` on another server. */
const ACCT_PATH = /^\/@([A-Za-z0-9_][A-Za-z0-9_.-]*)(?:@([A-Za-z0-9.-]+))?\/?$/;

/** A Bluesky handle: a DNS name, with no `@`. */
const BLUESKY_HANDLE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function acct(value: string | undefined): string | undefined {
  const normalized = normalizeFederatedAcct(value);
  return normalized && ACCT.test(normalized) ? normalized : undefined;
}

function httpUrl(link: string): URL | undefined {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
  if (url.username || url.password || url.port) return undefined;
  return url;
}

/** The domain a host's accounts are named under: a mirror's is the network it republishes (`bird.makeup` → `x.com`). */
function identityDomain(host: string): string {
  const lower = host.toLowerCase();
  return mirroredNetworkDomain(lower) ?? lower;
}

/**
 * The account a profile link names in itself, as `user@host`, or undefined:
 * a network's profile (`https://x.com/bots` → `bots@x.com`, a mirror's profile
 * as the account it republishes) or a fediverse profile page
 * (`https://mastodon.social/@ana` → `ana@mastodon.social`). A link that names
 * its account only by an id (`/users/1234`, a Bluesky DID) names none.
 */
export function profileAcctFromLink(link: string): string | undefined {
  const url = httpUrl(link);
  if (!url) return undefined;
  const upstream = networkUrlOf(url.href) ?? url.href;
  const network = acct(federatedUsernameFromUpstreamUrl(upstream));
  if (network) return network;
  if (url.search || url.hash) return undefined;
  const found = ACCT_PATH.exec(url.pathname);
  if (!found) return undefined;
  return acct(`${found[1]}@${found[2] ?? identityDomain(url.hostname)}`);
}

/**
 * The handle a source-profile mention (`label`, its `link`) opens, or undefined
 * when neither names one: the account its link names
 * ({@link profileAcctFromLink}); else, for a link that names its account by an
 * id, the label, only as a handle of that link's own network or server (a
 * Bluesky DID's `@alice.bsky.social`, an opaque actor URL's `@ana@its.host`).
 */
export function sourceMentionHandle(label: string, link: string): string | undefined {
  const fromLink = profileAcctFromLink(link);
  if (fromLink) return fromLink;
  const url = httpUrl(link);
  if (!url) return undefined;
  const name = label.trim().replace(/^@/, '');

  const upstream = parseUpstreamProfileUrl(url.href);
  if (upstream?.network === FEDERATION_NETWORKS.bluesky) {
    if (!BLUESKY_HANDLE.test(name)) return undefined;
    return acct(federatedUsernameFromUpstreamUrl(upstreamProfileUrl(upstream.network, name)));
  }

  const labelled = acct(name);
  if (!labelled) return undefined;
  return labelled.slice(labelled.indexOf('@') + 1) === identityDomain(url.hostname)
    ? labelled
    : undefined;
}
