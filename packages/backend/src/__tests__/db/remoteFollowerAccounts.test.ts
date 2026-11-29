/**
 * The accounts an `Update(Person)` reaches (`followRepository.ts`): local accounts
 * with at least one ACCEPTED, INBOUND, ActivityPub follow. `announceFederationHandles`
 * takes its candidates from here, because `actor_key_pairs` no longer lists new
 * accounts (signing moved to Oxy and nothing writes that table).
 *
 * The seeded local ids share a prefix no other suite uses, so they are contiguous
 * in `local_user_id` order on the shared database and the paging can be read
 * across them exactly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePostgres, connectPostgres } from '../../db/postgres';
import {
  REMOTE_FOLLOWER_EDGE,
  hasRemoteFollowers,
  pageLocalUsersWithRemoteFollowers,
  remoteFollowerHostCounts,
} from '../../db/federation/followRepository';
import { clearFederationScope, federationScope, seedFollow } from '../helpers/federationFixtures';

const scope = federationScope('remote-follower-accounts');
const PREFIX = 'zz-remote-follower-accounts-';
const local = (name: string) => `${PREFIX}${name}`;
const remote = (name: string) => `${scope.origin}/users/${name}`;

beforeAll(async () => {
  await connectPostgres();
  await clearFederationScope(scope);
  // a: two followers (listed once). e, f, g: one follower each.
  await seedFollow(scope, { localUserId: local('a'), remoteActorUri: remote('r1') });
  await seedFollow(scope, { localUserId: local('a'), remoteActorUri: remote('r2') });
  await seedFollow(scope, { localUserId: local('e'), remoteActorUri: remote('r1') });
  await seedFollow(scope, { localUserId: local('f'), remoteActorUri: remote('r1') });
  await seedFollow(scope, { localUserId: local('g'), remoteActorUri: remote('r3') });
  // Not reached by an Update: a pending follow, an account WE follow, a Bluesky follower.
  await seedFollow(scope, {
    localUserId: local('b'),
    remoteActorUri: remote('r1'),
    status: 'pending',
  });
  await seedFollow(scope, {
    localUserId: local('c'),
    remoteActorUri: remote('r1'),
    direction: 'outbound',
  });
  await seedFollow(scope, {
    localUserId: local('d'),
    remoteActorUri: `${scope.origin}/did/r4`,
    network: 'atproto',
  });
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

/** Every page from just before the prefix, keeping only this suite's ids. */
async function pagesOfOurs(limit: number): Promise<string[][]> {
  const pages: string[][] = [];
  let after = PREFIX;
  for (;;) {
    const page = await pageLocalUsersWithRemoteFollowers(after, limit);
    const ours = page.filter((id) => id.startsWith(PREFIX));
    if (ours.length > 0) pages.push(ours);
    if (page.length < limit || ours.length < page.length) return pages;
    after = page[page.length - 1];
  }
}

describe('local accounts with remote followers', () => {
  it('lists each followed account once, in id order, across pages', async () => {
    expect(await pagesOfOurs(2)).toEqual([
      [local('a'), local('e')],
      [local('f'), local('g')],
    ]);
    expect((await pagesOfOurs(500)).flat()).toEqual([
      local('a'),
      local('e'),
      local('f'),
      local('g'),
    ]);
  });

  it('leaves out pending, outbound and non-ActivityPub edges', async () => {
    const all = (await pagesOfOurs(500)).flat();
    for (const name of ['b', 'c', 'd']) expect(all).not.toContain(local(name));
  });

  it('answers per account', async () => {
    expect(await hasRemoteFollowers(local('a'))).toBe(true);
    expect(await hasRemoteFollowers(local('g'))).toBe(true);
    for (const name of ['b', 'c', 'd', 'nobody']) {
      expect(await hasRemoteFollowers(local(name))).toBe(false);
    }
  });

  it('counts accepted remote ActivityPub followers per server host', async () => {
    const host = new URL(scope.origin).hostname.toLowerCase();
    expect(await remoteFollowerHostCounts(local('a'))).toEqual({ [host]: 2 });
    expect(await remoteFollowerHostCounts(local('g'))).toEqual({ [host]: 1 });
    // Pending, outbound and Bluesky edges are not followers an Update reaches.
    for (const name of ['b', 'c', 'd', 'nobody']) {
      expect(await remoteFollowerHostCounts(local(name))).toEqual({});
    }
  });

  it('an empty status list matches nothing, never every row', async () => {
    const noStatus = { ...REMOTE_FOLLOWER_EDGE, statuses: [] };
    // With the filter dropped these would list every followed account and count
    // every follower of `a`; `followClauses` returns null and both answer empty.
    expect(await pageLocalUsersWithRemoteFollowers(PREFIX, 500, undefined, noStatus)).toEqual([]);
    expect(await remoteFollowerHostCounts(local('a'), undefined, noStatus)).toEqual({});
  });
});
