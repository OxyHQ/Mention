import { describe, expect, it } from 'bun:test';

/**
 * Following the moved channel on Allo for its Mention followers (Allo ADR 0004 §8), over fakes
 * of Oxy's follower graph and Allo's channel API.
 *
 * What a reviewer has to believe before it runs against production:
 *  1. The plan calls no Allo and follows nobody.
 *  2. Only a local person is followed for; federated, non-personal and automated accounts and
 *     the channel itself are skipped with a reason.
 *  3. Apply acts for each follower themselves, and never follows twice: a follower who already
 *     follows is reported as such.
 *  4. A failure is reported per follower and does not stop the rest.
 */

const { createAlloFollowClient, followerLineOf, moveChannelFollowersToAllo, skipReasonOf } =
  await import('../../scripts/moveChannelFollowersToAllo');
type SourceFollower = import('../../scripts/moveChannelFollowersToAllo').SourceFollower;
type AlloFollowClient = import('../../scripts/moveChannelFollowersToAllo').AlloFollowClient;

const CHANNEL = 'channel-account';
const TARGET = { channelOxyUserId: CHANNEL, alloHandle: 'notas' };

const FOLLOWERS: SourceFollower[] = [
  { id: 'ana', type: 'local', kind: 'personal' },
  { id: 'ben' },
  { id: 'remote', type: 'federated', isFederated: true },
  { id: 'org', type: 'local', kind: 'organization' },
  { id: 'bot', type: 'automated' },
  { id: CHANNEL, type: 'local' },
  { id: 'ana', type: 'local', kind: 'personal' },
];

function fakeAllo(following: Set<string>, failFor = new Set<string>()) {
  const calls: string[] = [];
  const allo: AlloFollowClient = {
    async viewer(id, handle) {
      calls.push(`viewer ${id} ${handle}`);
      if (failFor.has(id)) throw new Error('Allo answered 503 (unavailable)');
      return { following: following.has(id), requested: false };
    },
    async follow(id, handle) {
      calls.push(`follow ${id} ${handle}`);
      following.add(id);
      return { following: true, requested: false };
    },
  };
  return { allo, calls };
}

describe('moveChannelFollowersToAllo', () => {
  it('skips what is not a local person, and the channel itself, with a reason', () => {
    expect(skipReasonOf({ id: 'a', type: 'local', kind: 'personal' }, CHANNEL)).toBeNull();
    expect(skipReasonOf({ id: 'a' }, CHANNEL)).toBeNull();
    expect(skipReasonOf({ id: CHANNEL }, CHANNEL)).toBe('the channel account itself');
    expect(skipReasonOf({ id: 'a', isFederated: true }, CHANNEL)).toBe('a federated account');
    expect(skipReasonOf({ id: 'a', type: 'agent' }, CHANNEL)).toBe(
      "a agent account, not a person's",
    );
    expect(skipReasonOf({ id: 'a', kind: 'organization' }, CHANNEL)).toBe(
      "a organization account, not a person's",
    );
  });

  it('plans without calling Allo', async () => {
    const report = await moveChannelFollowersToAllo('plan', TARGET, {
      listFollowers: async () => FOLLOWERS,
    });
    expect(report).toMatchObject({
      followersRead: 6,
      eligible: 2,
      skipped: 4,
      followed: 0,
      failed: 0,
    });
    expect(report.followers.filter((f) => f.status === 'pending').map((f) => f.followerId)).toEqual(
      ['ana', 'ben'],
    );
  });

  it('follows for each local person once, and a rerun follows nobody again', async () => {
    const following = new Set<string>(['ben']);
    const { allo, calls } = fakeAllo(following);
    const first = await moveChannelFollowersToAllo('apply', TARGET, {
      listFollowers: async () => FOLLOWERS,
      allo,
    });
    expect(first).toMatchObject({ eligible: 2, followed: 1, alreadyFollowing: 1, failed: 0 });
    expect(calls).toEqual(['viewer ana notas', 'follow ana notas', 'viewer ben notas']);

    calls.length = 0;
    const again = await moveChannelFollowersToAllo('apply', TARGET, {
      listFollowers: async () => FOLLOWERS,
      allo,
    });
    expect(again).toMatchObject({ followed: 0, alreadyFollowing: 2 });
    expect(calls.some((c) => c.startsWith('follow'))).toBe(false);
  });

  it('reports a failure per follower and goes on', async () => {
    const { allo } = fakeAllo(new Set(), new Set(['ana']));
    const report = await moveChannelFollowersToAllo('apply', TARGET, {
      listFollowers: async () => FOLLOWERS,
      allo,
    });
    expect(report).toMatchObject({ followed: 1, failed: 1 });
    expect(report.followers.find((f) => f.followerId === 'ana')?.reason).toContain('503');
  });

  it('refuses to apply without an Allo client', async () => {
    await expect(
      moveChannelFollowersToAllo('apply', TARGET, { listFollowers: async () => [] }),
    ).rejects.toThrow('apply needs the Allo client');
  });

  it('logs a follower by place and status, never by id', () => {
    expect(followerLineOf({ followerId: 'ana', status: 'followed' }, 1)).toEqual({
      position: 1,
      status: 'followed',
    });
    expect(
      JSON.stringify(
        followerLineOf(
          { followerId: 'remote', status: 'skipped', reason: 'a federated account' },
          3,
        ),
      ),
    ).not.toContain('remote');
  });

  it('reads and follows on Allo with a fetch acting for that follower', async () => {
    const seen: Array<{ who: string; method: string; url: string }> = [];
    const client = createAlloFollowClient({
      baseUrl: 'https://allo.test/',
      fetchFor: (who) =>
        (async (url: string | URL | Request, init?: RequestInit) => {
          seen.push({ who, method: init?.method ?? 'GET', url: String(url) });
          const following = init?.method === 'POST';
          return new Response(
            JSON.stringify({ channel: { viewer: { following, requested: false } } }),
            {
              status: 200,
            },
          );
        }) as typeof fetch,
    });
    expect(await client.viewer('ana', 'notas')).toEqual({ following: false, requested: false });
    expect(await client.follow('ana', 'notas')).toEqual({ following: true, requested: false });
    expect(seen).toEqual([
      { who: 'ana', method: 'GET', url: 'https://allo.test/v1/channels/notas' },
      { who: 'ana', method: 'POST', url: 'https://allo.test/v1/channels/notas/follow' },
    ]);

    const refusing = createAlloFollowClient({
      baseUrl: 'https://allo.test',
      fetchFor: () =>
        (async () =>
          new Response(JSON.stringify({ error: { code: 'forbidden' } }), {
            status: 403,
          })) as unknown as typeof fetch,
    });
    await expect(refusing.follow('ana', 'notas')).rejects.toThrow(
      'POST /v1/channels/:handle/follow: Allo answered 403 (forbidden)',
    );
  });
});
