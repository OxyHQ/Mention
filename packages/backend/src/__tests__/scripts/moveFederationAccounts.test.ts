/**
 * The outbound Move (`moveFederationAccounts.ts`): what it sends, what it refuses
 * to send, and that a second run sends nothing. Every dependency is injected, so
 * no database, Redis or network is touched.
 */
import { describe, expect, it } from 'bun:test';
import {
  type MoveDependencies,
  actorListsAlias,
  buildMoveActivity,
  moveFederationAccounts,
  moveSelectionFromEnv,
} from '../../scripts/moveFederationAccounts';

const EARTH = 'mention.earth';
const ORG = 'mention.org';
const OPTIONS = {
  dryRun: false,
  batchSize: 2,
  pauseMs: 0,
  maxDeliveryBacklog: 100,
  backlogPollMs: 1,
  maxRuntimeMs: 60_000,
};

function harness(overrides: Partial<MoveDependencies> = {}) {
  const sent: Array<{ id: string; username: string; activity: Record<string, unknown> }> = [];
  const recorded = new Map<string, string>();
  const intents = new Map<string, string>();
  const events: Array<Parameters<MoveDependencies['logAccount']>[0]> = [];
  let locked = false;
  const users = new Map([
    ['id-nate', 'nate'],
    ['id-alice', 'alice'],
    ['id-bob', 'bob'],
  ]);
  const deps: MoveDependencies = {
    actorDomain: EARTH,
    targetDomain: ORG,
    accounts: 'all',
    store: {
      all: async () => new Map(recorded),
      intents: async () => new Map(intents),
      claim: async (id, target) => {
        if (intents.has(id)) return false;
        intents.set(id, target);
        return true;
      },
      set: async (id, target) => void recorded.set(id, target),
      lock: async () => (locked ? false : (locked = true)),
      unlock: async () => void (locked = false),
    },
    async *followedLocalIdPages() {
      yield ['id-nate', 'id-alice'];
      yield ['id-bob'];
    },
    resolveListedAccount: async (username) => {
      const id = [...users].find(([, name]) => name === username)?.[0];
      return id ? { oxyUserId: id, hasRemoteFollowers: true } : null;
    },
    usernamesFor: async (ids) =>
      new Map(ids.flatMap((id) => (users.has(id) ? [[id, users.get(id)!]] : []))),
    remoteFollowerHosts: async () => ({ 'mastodon.social': 3 }),
    isSharingEnabled: async () => true,
    targetReady: async () => true,
    sendMove: async (id, username, activity) => void sent.push({ id, username, activity }),
    deliveryBacklog: async () => 0,
    sleep: async () => undefined,
    now: () => 0,
    logAccount: async (event) => void events.push(event),
    ...overrides,
  };
  return { deps, sent, recorded, intents, events };
}

describe('the Move activity', () => {
  it('names the old actor as actor and object and the new one as target, with a stable id', () => {
    const activity = buildMoveActivity(EARTH, ORG, 'nate');
    expect(activity).toEqual({
      '@context': 'https://www.w3.org/ns/activitystreams',
      id: 'https://mention.earth/ap/users/nate#moves/mention.org',
      type: 'Move',
      actor: 'https://mention.earth/ap/users/nate',
      object: 'https://mention.earth/ap/users/nate',
      target: 'https://mention.org/ap/users/nate',
    });
    expect(buildMoveActivity(EARTH, ORG, 'nate')).toEqual(activity);
  });
});

describe('moving accounts', () => {
  it('sends one Move per account and records it', async () => {
    const { deps, sent, recorded } = harness();
    const result = await moveFederationAccounts(OPTIONS, deps);
    expect(result).toMatchObject({ candidates: 3, moved: 3, failed: 0, stopped: false });
    expect(sent.map((s) => s.username)).toEqual(['nate', 'alice', 'bob']);
    expect(recorded.get('id-nate')).toBe('https://mention.org/ap/users/nate');
  });

  it('sends nothing on a dry run and records nothing', async () => {
    const { deps, sent, recorded, intents, events } = harness();
    const result = await moveFederationAccounts({ ...OPTIONS, dryRun: true }, deps);
    expect(result).toMatchObject({ wouldMove: 3, moved: 0 });
    expect(sent).toEqual([]);
    expect(recorded.size).toBe(0);
    expect(intents.size).toBe(0);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ username: 'nate', status: 'wouldMove', remoteFollowers: 3 });
  });

  it('is idempotent: a second run sends nothing', async () => {
    const { deps, sent } = harness();
    await moveFederationAccounts(OPTIONS, deps);
    sent.length = 0;
    const second = await moveFederationAccounts(OPTIONS, deps);
    expect(second).toMatchObject({ alreadyMoved: 3, moved: 0 });
    expect(sent).toEqual([]);
  });

  it('moves only the listed accounts', async () => {
    const { deps, sent } = harness({ accounts: new Set(['alice']) });
    const result = await moveFederationAccounts(OPTIONS, deps);
    expect(result.moved).toBe(1);
    expect(sent.map((s) => s.username)).toEqual(['alice']);
  });

  it('counts a listed account that does not exist, and one with no remote followers', async () => {
    const { deps, sent } = harness({
      accounts: new Set(['ghost', 'bob']),
      resolveListedAccount: async (username) =>
        username === 'bob' ? { oxyUserId: 'id-bob', hasRemoteFollowers: false } : null,
    });
    const result = await moveFederationAccounts(OPTIONS, deps);
    expect(result).toMatchObject({ unresolvable: 1, noRemoteFollowers: 1, moved: 0 });
    expect(sent).toEqual([]);
  });

  it('sends nothing for an account whose target actor is not ready', async () => {
    const { deps, sent } = harness({ targetReady: async (name) => name !== 'alice' });
    const result = await moveFederationAccounts(OPTIONS, deps);
    expect(result).toMatchObject({ moved: 2, targetNotReady: 1 });
    expect(sent.map((s) => s.username)).not.toContain('alice');
  });

  it('skips accounts that turned fediverse sharing off', async () => {
    const { deps, sent } = harness({ isSharingEnabled: async (id) => id !== 'id-bob' });
    const result = await moveFederationAccounts(OPTIONS, deps);
    expect(result).toMatchObject({ moved: 2, sharingOff: 1 });
    expect(sent.map((s) => s.username)).not.toContain('bob');
  });

  it('records an uncertain enqueue and never resends it on a later run', async () => {
    let calls = 0;
    const { deps, recorded, intents } = harness({
      sendMove: async (_id, username) => {
        calls += 1;
        if (username === 'alice') {
          expect(intents.get('id-alice')).toBe('https://mention.org/ap/users/alice');
          throw new Error('queue acknowledgement lost');
        }
      },
    });
    const first = await moveFederationAccounts(OPTIONS, deps);
    expect(first).toMatchObject({ moved: 2, failed: 1 });
    expect(recorded.has('id-alice')).toBe(false);
    expect(calls).toBe(3);
    const second = await moveFederationAccounts(OPTIONS, deps);
    expect(second).toMatchObject({ alreadyMoved: 2, uncertain: 1, moved: 0 });
    expect(calls).toBe(3);
  });

  it('refuses to run as the identity it is moving to', async () => {
    const { deps } = harness({ actorDomain: ORG });
    await expect(moveFederationAccounts(OPTIONS, deps)).rejects.toThrow(/OLD identity/);
  });

  it('refuses a second concurrent run', async () => {
    const { deps } = harness();
    expect(await deps.store.lock()).toBe(true);
    await expect(moveFederationAccounts(OPTIONS, deps)).rejects.toThrow(/in progress/);
  });

  it('stops between batches when the delivery queue stays full past the deadline', async () => {
    let now = 0;
    const { deps, sent } = harness({
      deliveryBacklog: async () => (sent.length >= 2 ? 1000 : 0),
      now: () => now,
      sleep: async (ms) => void (now += ms),
    });
    const result = await moveFederationAccounts(
      { ...OPTIONS, maxRuntimeMs: 50, backlogPollMs: 100 },
      deps,
    );
    expect(result.stopped).toBe(true);
    expect(sent.length).toBe(2);
  });
});

describe('reading the selection from the environment', () => {
  it('requires a valid target domain and an account selection', () => {
    expect(() => moveSelectionFromEnv({})).toThrow(/MOVE_TARGET_DOMAIN/);
    expect(() =>
      moveSelectionFromEnv({ MOVE_TARGET_DOMAIN: 'not a domain', MOVE_ACCOUNTS: 'all' }),
    ).toThrow();
    expect(() => moveSelectionFromEnv({ MOVE_TARGET_DOMAIN: ORG })).toThrow(/MOVE_ACCOUNTS/);
  });

  it('reads `all` or a normalized username list, and refuses both together', () => {
    expect(
      moveSelectionFromEnv({ MOVE_TARGET_DOMAIN: 'Mention.Org', MOVE_ACCOUNTS: 'ALL' }),
    ).toEqual({
      targetDomain: ORG,
      accounts: 'all',
    });
    expect(
      moveSelectionFromEnv({ MOVE_TARGET_DOMAIN: ORG, MOVE_ACCOUNTS: 'Nate, alice' }).accounts,
    ).toEqual(new Set(['nate', 'alice']));
    expect(() =>
      moveSelectionFromEnv({ MOVE_TARGET_DOMAIN: ORG, MOVE_ACCOUNTS: 'all,nate' }),
    ).toThrow();
  });
});

describe('the target actor check', () => {
  const target = 'https://mention.org/ap/users/nate';
  const old = 'https://mention.earth/ap/users/nate';

  it('accepts an actor that names itself and lists the old actor', () => {
    expect(actorListsAlias({ id: target, alsoKnownAs: [old] }, target, old)).toBe(true);
    expect(actorListsAlias({ id: target, alsoKnownAs: old }, target, old)).toBe(true);
  });

  it('refuses a missing alias, another id, or garbage', () => {
    expect(actorListsAlias({ id: target }, target, old)).toBe(false);
    expect(actorListsAlias({ id: target, alsoKnownAs: ['https://x.example/u'] }, target, old)).toBe(
      false,
    );
    expect(actorListsAlias({ id: 'https://evil.example/u', alsoKnownAs: [old] }, target, old)).toBe(
      false,
    );
    expect(actorListsAlias(null, target, old)).toBe(false);
    expect(actorListsAlias('nope', target, old)).toBe(false);
  });
});
