/**
 * Oxy as the follow sync sees it (Oxy ADR 0069): the three follow reads, the
 * account lookup, the publication policy and an actor resolve, over in-memory
 * state. The follow routes answer in the shapes of `@oxy.so/contracts`, which the
 * code under test parses, and page and settle the way Oxy's feed does.
 */

import type { FederationFollowChange, FederationFollowState } from '@oxy.so/contracts';

/** How far behind now the feed's persistable cursor stays. */
const SETTLE_MS = 60_000;

/** A refusal as the Oxy SDK throws one. */
export function oxyFailure(status: number, details?: Record<string, unknown>): Error {
  return Object.assign(new Error(`Oxy answered ${status}`), { status, details });
}

/** The uuid v7 of an instant, ordered by `sequence` within it. */
export function cursorAt(at: number, sequence = 0): string {
  const time = at.toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-${sequence.toString(16).padStart(12, '0')}`;
}

export interface FakeAccount {
  username?: string;
  fediverseSharing?: boolean;
  /** `false`: the publication policy refuses this account federation. */
  mayFederate?: boolean;
}

export interface FakeActor {
  actorUri: string;
  canonicalAcct: string | null;
  protocol: string | null;
}

export interface FakeStateOptions {
  following?: boolean;
  blocked?: boolean;
  followerStatus?: 'active' | 'archived' | 'missing' | null;
  federated?: boolean;
  kind?: FederationFollowState['target']['kind'];
  targetStatus?: 'active' | 'archived' | 'missing' | null;
  userIds?: string[];
  primaryActorUri?: string | null;
  actors?: Array<string | FakeActor>;
}

interface FeedEvent extends FederationFollowChange {
  /** Scanned by the feed but not one it answers. */
  filtered: boolean;
}

const key = (followerId: string, targetId: string) => `${followerId} ${targetId}`;

export class FakeFollowFeed {
  readonly accounts = new Map<string, FakeAccount>();
  readonly states = new Map<string, FederationFollowState>();
  private events: FeedEvent[] = [];
  private sequence = 0;
  /** Events one page scans. */
  pageSize = 200;
  /** Every request made, as `METHOD path`. */
  requests: string[] = [];
  requestOptions: unknown[] = [];
  /** Throw for requests this matches. */
  failing: ((request: string) => unknown) | undefined;
  /** Runs before a state read is answered, with how many were answered before. */
  beforeStates: ((reads: number) => void) | undefined;
  stateReads = 0;
  /** Actors whose own server answers 410. Any other actor cannot be read just now. */
  readonly goneActors = new Set<string>();

  reset(): void {
    this.accounts.clear();
    this.states.clear();
    this.events = [];
    this.pageSize = 200;
    this.requests = [];
    this.requestOptions = [];
    this.failing = undefined;
    this.beforeStates = undefined;
    this.stateReads = 0;
    this.goneActors.clear();
  }

  /** What is true of one pair now. Defaults: a live local account and a remote target. */
  set(followerId: string, targetId: string, options: FakeStateOptions = {}): FederationFollowState {
    const actors = (options.actors ?? []).map((actor) =>
      typeof actor === 'string'
        ? { actorUri: actor, canonicalAcct: `${targetId}@remote`, protocol: 'activitypub' }
        : actor,
    );
    const state: FederationFollowState = {
      followerId,
      targetId,
      following: options.following ?? false,
      blocked: options.blocked ?? false,
      follower: {
        status: options.followerStatus === undefined ? 'active' : options.followerStatus,
        federated: options.federated ?? false,
      },
      target: {
        kind: options.kind ?? 'remote',
        status: options.targetStatus === undefined ? 'active' : options.targetStatus,
        userIds: options.userIds ?? [targetId],
        primaryActorUri:
          options.primaryActorUri === undefined
            ? (actors[0]?.actorUri ?? null)
            : options.primaryActorUri,
        actors,
      },
    };
    this.states.set(key(followerId, targetId), state);
    return state;
  }

  /** Append a feed event for a pair, written `ageMs` ago. */
  change(
    followerId: string,
    targetId: string,
    options: {
      type?: FederationFollowChange['type'];
      cause?: FederationFollowChange['cause'];
      ageMs?: number;
      filtered?: boolean;
    } = {},
  ): string {
    const at = Date.now() - (options.ageMs ?? 0);
    this.sequence += 1;
    const id = cursorAt(at, this.sequence);
    this.events.push({
      id,
      type: options.type ?? 'follow.removed',
      cause: options.cause ?? 'user_action',
      followerId,
      targetId,
      occurredAt: new Date(at).toISOString(),
      filtered: options.filtered ?? false,
    });
    this.events.sort((a, b) => (a.id < b.id ? -1 : 1));
    return id;
  }

  private changes(after: string) {
    const floor = cursorAt(Date.now() - SETTLE_MS);
    if (after === 'head') {
      return { changes: [], nextCursor: floor, safeCursor: floor, hasMore: false };
    }
    const page = this.events.filter((event) => event.id > after).slice(0, this.pageSize);
    const nextCursor = page.at(-1)?.id ?? after;
    return {
      changes: page.flatMap(({ filtered, ...event }) => (filtered ? [] : [event])),
      nextCursor,
      // Cursors are text: the earlier of the two sorts first.
      safeCursor: [nextCursor, floor].sort()[0],
      hasMore: page.length === this.pageSize,
    };
  }

  private answer(followerId: string, targetId: string): FederationFollowState {
    return (
      this.states.get(key(followerId, targetId)) ?? {
        followerId,
        targetId,
        following: false,
        blocked: false,
        follower: { status: null, federated: false },
        target: {
          kind: 'deleted',
          status: null,
          userIds: [targetId],
          primaryActorUri: null,
          actors: [],
        },
      }
    );
  }

  private edges(after: string | null) {
    const edges = [...this.states.values()]
      .filter((state) => state.following && !state.follower.federated)
      .sort((a, b) => (key(a.followerId, a.targetId) < key(b.followerId, b.targetId) ? -1 : 1));
    const from = after === null ? 0 : Number(after);
    const page = edges.slice(from, from + this.pageSize);
    return {
      edges: page.map(({ followerId, targetId }) => ({
        followerId,
        targetId,
        createdAt: new Date().toISOString(),
      })),
      nextCursor: from + page.length < edges.length ? String(from + page.length) : null,
    };
  }

  readonly serviceRequest = async (
    method: string,
    url: string,
    data?: unknown,
    options?: unknown,
  ): Promise<unknown> => {
    const request = `${method} ${url}`;
    this.requests.push(request);
    this.requestOptions.push(options);
    const failure = this.failing?.(request);
    if (failure) throw failure;
    const parsed = new URL(url, 'https://oxy.invalid');
    if (parsed.pathname === '/federation/follow-changes') {
      return this.changes(parsed.searchParams.get('after') ?? '');
    }
    if (parsed.pathname === '/federation/follow-states') {
      this.beforeStates?.(this.stateReads);
      this.stateReads += 1;
      const { pairs } = data as { pairs: Array<{ followerId: string; targetId: string }> };
      return {
        states: pairs.map(({ followerId, targetId }) =>
          structuredClone(this.answer(followerId, targetId)),
        ),
      };
    }
    if (parsed.pathname === '/federation/follow-edges') {
      return this.edges(parsed.searchParams.get('after'));
    }
    if (parsed.pathname === '/federation/identities/resolve') {
      const { actorUri } = data as { actorUri: string };
      throw this.goneActors.has(actorUri)
        ? oxyFailure(404, { sourceStatus: 410 })
        : oxyFailure(503);
    }
    throw new Error(`The fake Oxy has no route for ${request}`);
  };

  /** The client `getServiceOxyClient()` answers. */
  readonly client = {
    serviceRequest: this.serviceRequest,
    users: {
      get: async (id: string) => {
        this.requests.push(`GET /users/${id}`);
        const failure = this.failing?.(`GET /users/${id}`);
        if (failure) throw failure;
        const account = this.accounts.get(id);
        if (!account) return { id, username: 'nate' };
        return { id, username: account.username ?? 'nate', ...account };
      },
    },
    safety: {
      publicationPolicies: async ({ authorAccountIds }: { authorAccountIds: string[] }) => {
        const request = 'POST /safety/publication-policies';
        this.requests.push(request);
        const failure = this.failing?.(request);
        if (failure) throw failure;
        return {
          items: authorAccountIds.map((authorAccountId) => ({
            authorAccountId,
            policy: {
              publicationAllowed: true,
              federationAllowed: this.accounts.get(authorAccountId)?.mayFederate ?? true,
              requiredAudience: null,
            },
          })),
        };
      },
    },
  };
}
