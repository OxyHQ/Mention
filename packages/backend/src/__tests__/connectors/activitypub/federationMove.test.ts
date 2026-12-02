/**
 * The Move fields on the actor document (`federationMove.ts`). Off by default:
 * with no domain configured every actor document is what it was.
 */
import { describe, expect, it } from 'bun:test';
import {
  INSTANCE_ACTOR_USERNAME,
  createLocalActorBuilder,
  createUrlBuilders,
} from '@oxy.so/federation';
import {
  aliasActorUri,
  createFederationMovePolicy,
  isMovePolicyActive,
  movedToActorUri,
  withFederationMoveBuilder,
} from '../../../connectors/activitypub/federationMove';

const EARTH = 'mention.earth';
const ORG = 'mention.org';

const baseBuilder = (domain: string) =>
  createLocalActorBuilder({ domain, urls: createUrlBuilders(domain), media: {} as never });

const PARAMS = {
  username: 'nate',
  displayName: 'Nate',
  kind: 'person',
  publicKey: { keyId: 'k', publicKeyPem: 'pem' },
} as never;

describe('the move policy', () => {
  it('is inactive with nothing configured', () => {
    expect(isMovePolicyActive(createFederationMovePolicy({ actorDomain: EARTH }))).toBe(false);
  });

  it('is inactive when a domain is set but nobody moves', () => {
    const policy = createFederationMovePolicy({ actorDomain: EARTH, movedToDomain: ORG });
    expect(isMovePolicyActive(policy)).toBe(false);
  });

  it('ignores a domain equal to its own', () => {
    const policy = createFederationMovePolicy({
      actorDomain: EARTH,
      aliasDomain: EARTH,
      movedToDomain: 'WWW.mention.earth',
      movedToAccounts: 'all',
    });
    expect(isMovePolicyActive(policy)).toBe(false);
  });

  it('names the old actor on the new identity', () => {
    const policy = createFederationMovePolicy({ actorDomain: ORG, aliasDomain: EARTH });
    expect(isMovePolicyActive(policy)).toBe(true);
    expect(aliasActorUri(policy, 'Nate')).toBe('https://mention.earth/ap/users/nate');
  });

  it('names the new actor only for the accounts that move', () => {
    const policy = createFederationMovePolicy({
      actorDomain: EARTH,
      movedToDomain: ORG,
      movedToAccounts: ['Nate'],
    });
    expect(movedToActorUri(policy, 'nate')).toBe('https://mention.org/ap/users/nate');
    expect(movedToActorUri(policy, 'alice')).toBeUndefined();
  });

  it('moves everybody on `all`, but never the instance actor', () => {
    const policy = createFederationMovePolicy({
      actorDomain: EARTH,
      aliasDomain: ORG,
      movedToDomain: ORG,
      movedToAccounts: 'all',
    });
    expect(movedToActorUri(policy, 'alice')).toBe('https://mention.org/ap/users/alice');
    expect(movedToActorUri(policy, INSTANCE_ACTOR_USERNAME)).toBeUndefined();
    expect(aliasActorUri(policy, INSTANCE_ACTOR_USERNAME)).toBeUndefined();
  });
});

describe('the actor document', () => {
  it('is returned untouched when the policy is inactive', () => {
    const builder = baseBuilder(EARTH);
    const wrapped = withFederationMoveBuilder(
      builder,
      createFederationMovePolicy({ actorDomain: EARTH }),
    );
    expect(wrapped).toBe(builder);
  });

  it('lists the old actor in alsoKnownAs on the new identity, keeping existing aliases', () => {
    const wrapped = withFederationMoveBuilder(
      baseBuilder(ORG),
      createFederationMovePolicy({ actorDomain: ORG, aliasDomain: EARTH }),
    );
    const actor = wrapped({
      ...(PARAMS as object),
      alsoKnownAs: ['https://x.example/users/nate'],
    } as never);
    expect(actor.id).toBe('https://mention.org/ap/users/nate');
    expect(actor.alsoKnownAs).toEqual([
      'https://x.example/users/nate',
      'https://mention.earth/ap/users/nate',
    ]);
    expect(actor).not.toHaveProperty('movedTo');
  });

  it('publishes movedTo on the old identity for a moved account only', () => {
    const wrapped = withFederationMoveBuilder(
      baseBuilder(EARTH),
      createFederationMovePolicy({
        actorDomain: EARTH,
        movedToDomain: ORG,
        movedToAccounts: ['nate'],
      }),
    );
    const moved = wrapped(PARAMS);
    expect(moved.id).toBe('https://mention.earth/ap/users/nate');
    expect(moved.movedTo).toBe('https://mention.org/ap/users/nate');
    const stays = wrapped({ ...(PARAMS as object), username: 'alice' } as never);
    expect(stays).not.toHaveProperty('movedTo');
  });
});
