/**
 * MentionFeed's `feedPrebuild` fills each post row's PostItem row ahead of the scroll, and keeps
 * a row it built before while that row still fits the post: a rebuild of the feed (a like, a new
 * page) reads only the rows it changed. PostItem's own row reading is MentionPost's and is stood in
 * for here.
 */

import type { HydratedPost } from '@mention/shared-types';

import {
  buildFeedRows,
  type FeedRow,
  type FeedRowsInput,
} from '@/Sources/MentionFeed/FeedRows.bloom';
import { feedPrebuild } from '@/Sources/MentionFeed/FeedPrebuild.bloom';

/** Each row PostItem read, by post id; a row fits while its post's `version` is the one read. */
const mockBuilt: string[] = [];
jest.mock('@/Sources/MentionPost/PostRowData.bloom', () => ({
  __esModule: true,
  postItemRow: (post: { id: string; version?: number }, now: Date) => {
    mockBuilt.push(post.id);
    return { id: post.id, version: post.version ?? 0, at: now.getTime() };
  },
  PostItemRow$fits: (
    row: { id: string; version: number },
    post: { id: string; version?: number },
  ) => row.id === post.id && row.version === (post.version ?? 0),
}));

function post(id: string, version = 0): HydratedPost {
  return { id, user: { id: 'author' }, version } as unknown as HydratedPost;
}

function rows(items: HydratedPost[]): FeedRow[] {
  return [
    ...buildFeedRows({
      items,
      blockedSet: new Set(),
      threaded: false,
      localStamps: new Map(),
      now: 0,
      interstitials: [{ key: 'card', kind: 'suggestedUsers', afterSliceKey: 'a' }],
    } as unknown as FeedRowsInput),
  ];
}

const NOW = Date.parse('2026-12-02T12:00:00.000Z');

function prebuiltOf(row: FeedRow) {
  return row.kind === 'post'
    ? (row.row.prebuilt as unknown as { id: string; at: number })
    : undefined;
}

describe('feedPrebuild', () => {
  beforeEach(() => {
    mockBuilt.length = 0;
  });

  it('reads each post row once, at the time given, and leaves a card as it is', () => {
    const built = [...feedPrebuild(rows([post('a'), post('b')]), NOW)];
    expect(mockBuilt).toEqual(['a', 'b']);
    expect(built.map((row) => row.kind)).toEqual(['post', 'interstitial', 'post']);
    expect(prebuiltOf(built[0])).toMatchObject({ id: 'a', at: NOW });
    expect(built[1]).toEqual(rows([post('a'), post('b')])[1]);
  });

  it('keeps the rows built before while they fit, and reads only a changed or a new one', () => {
    const first = [...feedPrebuild(rows([post('a'), post('b')]), NOW)];
    mockBuilt.length = 0;
    const next = [...feedPrebuild(rows([post('a'), post('b', 1), post('c')]), NOW, first)];
    expect(mockBuilt).toEqual(['b', 'c']);
    expect(prebuiltOf(next[0])).toBe(prebuiltOf(first[0]));
  });

  it('changes nothing else of a row', () => {
    const [plain] = rows([post('a')]);
    const [built] = feedPrebuild([plain], NOW);
    if (plain.kind !== 'post' || built.kind !== 'post') throw new Error('post rows');
    expect(built.row.prebuilt).toBeDefined();
    expect({ ...built.row, prebuilt: undefined }).toEqual({ ...plain.row, prebuilt: undefined });
  });
});
