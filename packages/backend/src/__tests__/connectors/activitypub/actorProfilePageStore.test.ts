import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `federated_actors.url` — the actor's HTML profile page, which a federated
 * profile's `rel=canonical` names — is written on every ActivityPub upsert from
 * the document Oxy read, and only when it is a page on the actor's own host. A
 * refresh that no longer names one clears it, so a canonical never outlives the
 * page.
 *
 * Real Postgres for the actor row; the remote (`signedFetch`) and Oxy (identity
 * resolution, projection) are the doubles.
 */

const mocks = vi.hoisted(() => ({
  signedFetch: vi.fn(),
  resolveOxyIdentity: vi.fn(),
}));

vi.mock('node:dns/promises', () => ({
  lookup: async (hostname: string) => {
    throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), {
      code: 'ENOTFOUND',
      syscall: 'getaddrinfo',
      hostname,
    });
  },
}));
vi.mock('../../../connectors/activitypub/helpers', async () => {
  const actual = await vi.importActual<typeof import('../../../connectors/activitypub/helpers')>(
    '../../../connectors/activitypub/helpers',
  );
  return { ...actual, signedFetch: mocks.signedFetch };
});
vi.mock('../../../connectors/oxyIdentity', async () => {
  const { observeOxySourceDouble } = await import('../../helpers/oxyIdentityFixtures');
  return {
    resolveOxyIdentity: mocks.resolveOxyIdentity,
    observeOxySource: observeOxySourceDouble(mocks.signedFetch, mocks.resolveOxyIdentity),
  };
});
vi.mock('../../../connectors/identity', () => ({
  reportFederatedActorGone: vi.fn(async () => 'archived'),
}));
vi.mock('../../../services/accounts/ActorIdentityProjectionService', () => ({
  reconcileActorIdentityProjection: vi.fn(async () => ({ postsChanged: 0 })),
}));

import { closePostgres, connectPostgres } from '../../../db/postgres';
import { actorService } from '../../../connectors/activitypub/actor.service';
import { clearFederationScope, federationScope, readActor } from '../../helpers/federationFixtures';
import { oxyIdentityFixture } from '../../helpers/oxyIdentityFixtures';

const scope = federationScope('actor-profile-page');
const ACTOR = `${scope.origin}/users/alice`;

/** The `url` the actor document states this time (absent when undefined). */
let statedUrl: unknown;

beforeAll(connectPostgres);
afterAll(closePostgres);

beforeEach(() => {
  vi.clearAllMocks();
  statedUrl = undefined;
  mocks.signedFetch.mockImplementation(async (url: string) => {
    if (url !== ACTOR) return new Response('', { status: 404 });
    return new Response(
      JSON.stringify({
        '@context': 'https://www.w3.org/ns/activitystreams',
        id: ACTOR,
        type: 'Person',
        preferredUsername: 'alice',
        inbox: `${ACTOR}/inbox`,
        outbox: `${ACTOR}/outbox`,
        ...(statedUrl === undefined ? {} : { url: statedUrl }),
      }),
      { status: 200, headers: { 'content-type': 'application/activity+json' } },
    );
  });
  mocks.resolveOxyIdentity.mockImplementation(
    async ({ actorUri, transportAcct }: { actorUri: string; transportAcct: string }) =>
      oxyIdentityFixture({
        actorUri,
        transportAcct,
        canonicalAcct: transportAcct,
        network: scope.domain,
        userId: scope.user('alice'),
      }),
  );
});

afterEach(async () => {
  await clearFederationScope(scope);
});

describe("an ActivityPub actor's profile page", () => {
  it('is stored from the actor document, and cleared when a refresh no longer names it', async () => {
    statedUrl = `${scope.origin}/@alice`;
    await actorService.fetchRemoteActor(ACTOR);
    expect((await readActor(ACTOR))?.url).toBe(`${scope.origin}/@alice`);

    statedUrl = undefined;
    await actorService.fetchRemoteActor(ACTOR);
    expect((await readActor(ACTOR))?.url).toBeUndefined();
  });

  it('is not stored when it is on another host', async () => {
    statedUrl = 'https://elsewhere.test/@alice';
    await actorService.fetchRemoteActor(ACTOR);
    const stored = await readActor(ACTOR);
    expect(stored?.acct).toBe(`alice@${scope.domain}`);
    expect(stored?.url).toBeUndefined();
  });
});
