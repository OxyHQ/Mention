/**
 * `findStaleActorsForRefresh` against a real server, because the bug it pins
 * cannot be seen anywhere else.
 *
 * The query compared `last_fetched_at` through a raw `sql` template with the
 * threshold interpolated as a bind parameter. A raw template has no column
 * behind its parameters, so drizzle has no encoder to apply and the `Date` goes
 * to `postgres.js` as-is — which wants a string and throws `The "string"
 * argument must be of type string or an instance of Buffer or ArrayBuffer.
 * Received an instance of Date`. Every tick of the federation-periodic refresh
 * failed on it from the Postgres port (2026-08-02) until this was found in
 * production nearly seven weeks later.
 *
 * `tsc` cannot see it: the template is `SQL`, the threshold is a `Date`, and
 * both are true. A unit test with a mocked driver cannot see it either, because
 * the mock accepts whatever it is handed. Only a real bind raises it — so this
 * suite asserts the POPULATION the query must return, and gets the crash for
 * free on the way.
 *
 * The three rows are the three branches: below the threshold, never fetched
 * (NULL, which `<` alone would discard — the most stale row excluded by the
 * comparison that exists to find it), and above the threshold.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';

import { closePostgres, connectPostgres } from '../../db/postgres';
import { findStaleActorsForRefresh } from '../../db/federation/actorRepository';
import { clearFederationScope, federationScope, seedActor } from '../helpers/federationFixtures';

const scope = federationScope('federation-stale-refresh');

const THRESHOLD = new Date('2026-06-01T00:00:00.000Z');
const BEFORE = new Date('2026-05-01T00:00:00.000Z');
const AFTER = new Date('2026-07-01T00:00:00.000Z');

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

/** Only the rows this suite seeded — the query itself is instance-wide. */
async function ownStale(): Promise<string[]> {
  const rows = await findStaleActorsForRefresh(THRESHOLD, [], 500);
  return rows
    .map((row) => row.uri)
    .filter((uri) => uri.startsWith(scope.origin))
    .sort();
}

describe('findStaleActorsForRefresh', () => {
  it('selects the stale and the never-fetched, and skips the fresh', async () => {
    // `oxyUserId` is what makes each row REACHABLE — the query's second
    // predicate — so the staleness comparison is the only thing under test.
    await seedActor(scope, { username: 'stale', oxyUserId: 'oxy-stale', lastFetchedAt: BEFORE });
    await seedActor(scope, { username: 'never', oxyUserId: 'oxy-never', lastFetchedAt: null });
    await seedActor(scope, { username: 'fresh', oxyUserId: 'oxy-fresh', lastFetchedAt: AFTER });

    expect(await ownStale()).toEqual([
      `${scope.origin}/users/never`,
      `${scope.origin}/users/stale`,
    ]);
  });

  it('serves followed accounts first, then the longest-waiting', async () => {
    // Older than any other suite's rows, so a bounded batch holds these.
    const seed = (username: string, lastFetchedAt: Date) =>
      seedActor(scope, { username, oxyUserId: scope.user(username), lastFetchedAt });
    await seed('newer', new Date('1991-01-02T00:00:00.000Z'));
    await seed('older', new Date('1991-01-01T00:00:00.000Z'));
    const followedNewer = await seed('followed-newer', new Date('1995-01-02T00:00:00.000Z'));
    const followedOlder = await seed('followed-older', new Date('1995-01-01T00:00:00.000Z'));
    const followed = [followedNewer.uri, followedOlder.uri];

    const rows = await findStaleActorsForRefresh(THRESHOLD, followed, 500);
    const own = rows.map((row) => row.uri).filter((uri) => uri.startsWith(scope.origin));

    expect(own).toEqual(
      ['followed-older', 'followed-newer', 'older', 'newer'].map(
        (name) => `${scope.origin}/users/${name}`,
      ),
    );
    // The followed ones take the batch even though the others have waited longer.
    const batch = await findStaleActorsForRefresh(THRESHOLD, followed, 2);
    expect(batch.map((row) => row.uri)).toEqual([followedOlder.uri, followedNewer.uri]);
  });

  it('skips suspended accounts, followed or not', async () => {
    const gone = await seedActor(scope, {
      username: 'gone',
      oxyUserId: scope.user('gone'),
      lastFetchedAt: BEFORE,
      suspended: true,
    });
    await seedActor(scope, {
      username: 'gone-unfollowed',
      oxyUserId: scope.user('gone-unfollowed'),
      lastFetchedAt: null,
      suspended: true,
    });

    const rows = await findStaleActorsForRefresh(THRESHOLD, [gone.uri], 500);
    expect(rows.filter((row) => row.uri.startsWith(scope.origin))).toEqual([]);
  });

  it('leaves out the accounts a caller is backing off', async () => {
    const waiting = await seedActor(scope, {
      username: 'waiting',
      oxyUserId: scope.user('waiting'),
      lastFetchedAt: BEFORE,
    });
    await seedActor(scope, { username: 'due', oxyUserId: scope.user('due'), lastFetchedAt: null });

    const rows = await findStaleActorsForRefresh(THRESHOLD, [waiting.uri], 500, {
      excludeUris: [waiting.uri],
    });
    expect(rows.map((row) => row.uri).filter((uri) => uri.startsWith(scope.origin))).toEqual([
      `${scope.origin}/users/due`,
    ]);
  });

  it('binds the threshold rather than asserting over it', async () => {
    // The narrowest possible statement of the defect: one row, one comparison,
    // and a call that either binds a `Date` the driver can encode or throws
    // before it ever reaches the planner. Kept separate from the population
    // test so a future change that breaks the BIND is not reported as a change
    // in which rows are selected.
    await seedActor(scope, { username: 'bind', oxyUserId: 'oxy-bind', lastFetchedAt: BEFORE });

    await expect(findStaleActorsForRefresh(THRESHOLD, [], 1)).resolves.toBeInstanceOf(Array);
  });
});
