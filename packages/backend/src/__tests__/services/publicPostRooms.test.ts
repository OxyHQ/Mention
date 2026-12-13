/**
 * A reader with no session hears a PUBLIC post's replies on the public namespace: the join is
 * the server's decision (the post is public and its read gate answers yes for an anonymous
 * reader), bounded per socket and per address, and the notice that reaches the room names
 * nobody. The read gate itself has its own suites.
 */

import { POST_ENGAGEMENT_EVENTS } from '@mention/shared-types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  publicPosts: new Set<string>(),
  readable: vi.fn(async (_postId: string, _viewer: string, _options?: unknown) => true),
  emitted: [] as Array<{ namespace: string; room: string; event: string; payload: unknown }>,
}));

vi.mock('../../db/posts/publicPost', () => ({
  isPublicPost: vi.fn(async (postId: string) => state.publicPosts.has(postId)),
}));
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { canViewerReadPostId: state.readable },
}));
vi.mock('../../db/posts/postRepository', () => ({ readPostCounters: vi.fn(async () => null) }));
vi.mock('../../services/engagement/engagementCountPrivacy', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../services/engagement/engagementCountPrivacy')>();
  return { ...actual, loadEngagementCountPrivacy: vi.fn(async () => actual.DEFAULT_PRIVACY) };
});
vi.mock('../../services/engagement/shownEngagement', () => ({
  loadShownOrigins: vi.fn(async () => new Map()),
  composeShownCounts: vi.fn(),
}));
vi.mock('../../runtime/socketServer', () => {
  const namespace = (name: string) => ({
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => {
        state.emitted.push({ namespace: name, room, event, payload });
      },
    }),
  });
  return {
    getRuntimeSocketServer: () => ({ ...namespace('/'), of: (name: string) => namespace(name) }),
  };
});

import { broadcastPostEngagement } from '../../services/engagement/postEngagementBroadcast';
import {
  admitAddressJoin,
  JOINS_PER_ADDRESS_PER_MINUTE,
  MAX_PUBLIC_POST_ROOMS_PER_SOCKET,
  registerPublicPostRoomHandlers,
  resetPublicPostRooms,
} from '../../services/events/PublicPostRooms';

/** A socket on the public namespace, its handlers called directly. */
function fakeSocket(address = '203.0.113.7') {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const socket = {
    id: `s-${Math.random()}`,
    connected: true,
    rooms: new Set<string>(),
    request: { headers: {}, socket: { remoteAddress: address } },
    on: (event: string, handler: (...args: unknown[]) => void) => handlers.set(event, handler),
    join: (room: string) => socket.rooms.add(room),
    leave: (room: string) => socket.rooms.delete(room),
  };
  const limiter = {
    wrap: (_s: unknown, _e: string, handler: (...args: unknown[]) => void) => handler,
  };
  registerPublicPostRoomHandlers(socket as never, limiter);
  return {
    socket,
    join: async (postId: unknown) => {
      handlers.get('joinPost')?.(postId);
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    leave: (postId: string) => handlers.get('leavePost')?.(postId),
  };
}

beforeEach(() => {
  resetPublicPostRooms();
  state.publicPosts.clear();
  state.emitted.length = 0;
  state.readable.mockReset();
  state.readable.mockResolvedValue(true);
});

describe('joining a post room with no session', () => {
  it('joins a public post whose read gate answers yes for an anonymous reader', async () => {
    state.publicPosts.add('p1');
    const { socket, join } = fakeSocket();
    await join('p1');
    expect(socket.rooms.has('public-post:p1')).toBe(true);
    expect(state.readable).toHaveBeenCalledWith('p1', '', {
      safetyRequester: { accessToken: null },
    });
  });

  it('never joins a post that is not public, nor one the gate withholds', async () => {
    const { socket, join } = fakeSocket();
    await join('private-post');
    expect(state.readable).not.toHaveBeenCalled();
    state.publicPosts.add('withheld');
    state.readable.mockResolvedValue(false);
    await join('withheld');
    expect(socket.rooms.size).toBe(0);
  });

  it('fails closed when the gate cannot answer', async () => {
    state.publicPosts.add('p1');
    state.readable.mockRejectedValue(new Error('oxy down'));
    const { socket, join } = fakeSocket();
    await join('p1');
    expect(socket.rooms.size).toBe(0);
  });

  it('ignores what is not a post id', async () => {
    const { socket, join } = fakeSocket();
    await join({ id: 'p1' });
    await join('x'.repeat(65));
    expect(socket.rooms.size).toBe(0);
  });

  it('honours a leave sent while the gate was asked', async () => {
    state.publicPosts.add('p1');
    let answer: (value: boolean) => void = () => {};
    state.readable.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { socket, join, leave } = fakeSocket();
    const joined = join('p1');
    leave('p1');
    answer(true);
    await joined;
    expect(socket.rooms.size).toBe(0);
  });

  it('keeps at most a socket-full of rooms, the oldest left for the newest', async () => {
    const { socket, join } = fakeSocket();
    for (let index = 0; index <= MAX_PUBLIC_POST_ROOMS_PER_SOCKET; index += 1) {
      state.publicPosts.add(`p${index}`);
      await join(`p${index}`);
    }
    expect(socket.rooms.size).toBe(MAX_PUBLIC_POST_ROOMS_PER_SOCKET);
    expect(socket.rooms.has('public-post:p0')).toBe(false);
    expect(socket.rooms.has(`public-post:p${MAX_PUBLIC_POST_ROOMS_PER_SOCKET}`)).toBe(true);
  });

  it('bounds the joins of one address a minute, whatever the sockets', () => {
    for (let index = 0; index < JOINS_PER_ADDRESS_PER_MINUTE; index += 1) {
      expect(admitAddressJoin('addr', 1_000)).toBe(true);
    }
    expect(admitAddressJoin('addr', 1_000)).toBe(false);
    expect(admitAddressJoin('another', 1_000)).toBe(true);
    // A minute later the address may join again.
    expect(admitAddressJoin('addr', 61_001)).toBe(true);
  });
});

describe('what a public post room hears', () => {
  it('hears a replied notice with the shown count, the origin flag and nobody named', async () => {
    state.publicPosts.add('p1');
    await broadcastPostEngagement({
      event: POST_ENGAGEMENT_EVENTS.REPLIED,
      postId: 'p1',
      counts: { replies: 12 },
      actorId: 'replier-1',
      originReplies: true,
      imported: false,
    });
    const heard = state.emitted.filter((entry) => entry.namespace === '/public');
    expect(heard).toEqual([
      {
        namespace: '/public',
        room: 'public-post:p1',
        event: 'post:replied',
        payload: {
          postId: 'p1',
          repliesCount: 12,
          originReplies: true,
          timestamp: expect.any(String),
        },
      },
    ]);
    // The signed-in room keeps its own payload.
    expect(state.emitted.find((entry) => entry.namespace === '/')?.payload).toMatchObject({
      actorId: 'replier-1',
      originReplies: true,
    });
  });

  it('hears nothing about a post that is no longer public, nor any other event', async () => {
    await broadcastPostEngagement({
      event: POST_ENGAGEMENT_EVENTS.REPLIED,
      postId: 'made-private',
      counts: { replies: 3 },
      imported: false,
    });
    state.publicPosts.add('p1');
    await broadcastPostEngagement({
      event: POST_ENGAGEMENT_EVENTS.LIKED,
      postId: 'p1',
      counts: { likes: 3 },
      imported: false,
    });
    expect(state.emitted.filter((entry) => entry.namespace === '/public')).toEqual([]);
  });
});
