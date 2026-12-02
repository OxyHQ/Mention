/**
 * The two halves of an ActivityPub `Move` on an actor document, driven by
 * configuration so ONE codebase can run as the old identity and as the new one
 * (docs/mention-org-domain-move.md: mention.earth lapses, so every account's
 * actor moves to mention.org).
 *
 *  - `FEDERATION_ALSO_KNOWN_AS_DOMAIN` (set on the NEW identity, mention.org):
 *    every local actor lists `https://<that domain>/ap/users/<user>` in
 *    `alsoKnownAs`. A Mastodon `Move` is only honoured when the target names the
 *    old actor there.
 *  - `FEDERATION_MOVED_TO_DOMAIN` + `FEDERATION_MOVED_TO_ACCOUNTS` (set on the OLD
 *    identity, mention.earth): the listed accounts (or `all`) publish
 *    `movedTo: https://<that domain>/ap/users/<user>`. Set it only AFTER the
 *    `Move` has been delivered: a receiver that re-reads the old actor treats it
 *    as the account having left.
 *
 * OFF BY DEFAULT. With neither domain set no actor document changes, byte for
 * byte. Pure functions of the username and the configuration: no I/O, so they
 * cannot fail open on an outage. The instance actor never moves: it is not a
 * person and Mastodon verifies it on every signed fetch.
 */
import {
  INSTANCE_ACTOR_USERNAME,
  createUrlBuilders,
  isSameFederationHost,
  normalizeActorUsername,
  type LocalActorBuilder,
} from '@oxy.so/federation';
import { ALL_HANDLE_DOMAIN_ACCOUNTS, config } from '../../config';

export interface FederationMovePolicy {
  /** This deployment's own actor domain. */
  readonly actorDomain: string;
  /** The OLD identity's domain, listed in `alsoKnownAs`; undefined when not a move target. */
  readonly aliasDomain?: string;
  /** The NEW identity's domain, published as `movedTo`; undefined when not moving out. */
  readonly movedToDomain?: string;
  /** Normalized usernames, or `all`. */
  readonly movedToAccounts: typeof ALL_HANDLE_DOMAIN_ACCOUNTS | ReadonlySet<string>;
}

export function createFederationMovePolicy(input: {
  actorDomain: string;
  aliasDomain?: string | null;
  movedToDomain?: string | null;
  movedToAccounts?: typeof ALL_HANDLE_DOMAIN_ACCOUNTS | readonly string[] | null;
}): FederationMovePolicy {
  const accounts = input.movedToAccounts ?? [];
  // A domain equal to our own is a no-op at best and a self-referential Move at
  // worst, so it is dropped here rather than trusted.
  const other = (domain: string | null | undefined): string | undefined =>
    domain && !isSameFederationHost(domain, input.actorDomain) ? domain : undefined;
  return {
    actorDomain: input.actorDomain,
    aliasDomain: other(input.aliasDomain),
    movedToDomain: other(input.movedToDomain),
    movedToAccounts:
      accounts === ALL_HANDLE_DOMAIN_ACCOUNTS
        ? ALL_HANDLE_DOMAIN_ACCOUNTS
        : new Set(accounts.map(normalizeActorUsername).filter(Boolean)),
  };
}

function isMovable(username: string): string | null {
  const name = normalizeActorUsername(username);
  return name && name !== INSTANCE_ACTOR_USERNAME ? name : null;
}

/** The actor URI `username` has on the old identity, or undefined when no alias is configured. */
export function aliasActorUri(policy: FederationMovePolicy, username: string): string | undefined {
  const name = isMovable(username);
  if (!name || !policy.aliasDomain) return undefined;
  return createUrlBuilders(policy.aliasDomain).actor(name);
}

/** The actor URI `username` has moved to, or undefined when the account is not moving out. */
export function movedToActorUri(
  policy: FederationMovePolicy,
  username: string,
): string | undefined {
  const name = isMovable(username);
  if (!name || !policy.movedToDomain) return undefined;
  const { movedToAccounts } = policy;
  if (movedToAccounts !== ALL_HANDLE_DOMAIN_ACCOUNTS && !movedToAccounts.has(name))
    return undefined;
  return createUrlBuilders(policy.movedToDomain).actor(name);
}

/** Whether the policy can change any actor document at all. */
export function isMovePolicyActive(policy: FederationMovePolicy): boolean {
  if (policy.aliasDomain) return true;
  return (
    Boolean(policy.movedToDomain) &&
    (policy.movedToAccounts === ALL_HANDLE_DOMAIN_ACCOUNTS || policy.movedToAccounts.size > 0)
  );
}

/**
 * Bind the Move fields around an actor builder. The GET actor route and the
 * `Update(Person)` broadcast share the one builder, so both carry them. An
 * inactive policy returns the builder untouched.
 */
export function withFederationMoveBuilder(
  builder: LocalActorBuilder,
  policy: FederationMovePolicy,
): LocalActorBuilder {
  if (!isMovePolicyActive(policy)) return builder;
  return (params) => {
    const alias = aliasActorUri(policy, params.username);
    const alsoKnownAs = alias ? [...(params.alsoKnownAs ?? []), alias] : params.alsoKnownAs;
    const actor = builder(alsoKnownAs === params.alsoKnownAs ? params : { ...params, alsoKnownAs });
    const movedTo = movedToActorUri(policy, params.username);
    // Assigned after the build so it works with any @oxy.so/federation version;
    // Mastodon reads the compacted `movedTo` key directly.
    return movedTo ? { ...actor, movedTo } : actor;
  };
}

/** The process's policy, from the `FEDERATION_ALSO_KNOWN_AS_DOMAIN` and `FEDERATION_MOVED_TO_*` configuration. */
export const federationMovePolicy: FederationMovePolicy = createFederationMovePolicy({
  actorDomain: config.federation.actorDomain,
  aliasDomain: config.federation.alsoKnownAsDomain,
  movedToDomain: config.federation.movedToDomain,
  movedToAccounts: config.federation.movedToAccounts,
});
