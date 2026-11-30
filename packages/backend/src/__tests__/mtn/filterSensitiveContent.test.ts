import { describe, expect, it } from 'vitest';
import type { FeedPostSlice } from '@mention/shared-types';
import { filterSensitiveContent } from '../../mtn/feed/tuners/filterSensitiveContent';

/** Only what the tuner reads. */
function slice(
  posts: Array<{ id: string; sensitive?: boolean }>,
  reason?: FeedPostSlice['reason'],
): FeedPostSlice {
  return {
    _sliceKey: posts.map((post) => post.id).join('+'),
    items: posts.map((post) => ({
      post: { id: post.id, metadata: { isSensitive: post.sensitive === true } },
      isThreadParent: false,
      isThreadChild: false,
      isThreadLastChild: false,
    })),
    isIncompleteThread: false,
    ...(reason ? { reason } : {}),
  } as unknown as FeedPostSlice;
}

const ids = (slices: FeedPostSlice[]) =>
  slices.map((entry) => entry.items.map((item) => item.post.id));
const hide = { preferences: { hideSensitive: true } };

describe('filterSensitiveContent', () => {
  it('leaves everything for a viewer who opted in', () => {
    const slices = [slice([{ id: 'a', sensitive: true }])];
    expect(filterSensitiveContent(slices, { preferences: { hideSensitive: false } })).toBe(slices);
  });

  it('drops a sensitive continuation and keeps the rest of the thread', () => {
    const [kept] = filterSensitiveContent(
      [slice([{ id: 'root' }, { id: 'next', sensitive: true }, { id: 'last' }])],
      hide,
    );
    expect(kept.items.map((item) => item.post.id)).toEqual(['root', 'last']);
    expect(kept._sliceKey).toBe('root+last');
  });

  it('drops the whole slice when the post the feed selected is sensitive', () => {
    const reply = { type: 'replyContext' } as FeedPostSlice['reason'];
    expect(
      ids(
        filterSensitiveContent(
          [slice([{ id: 'parent' }, { id: 'reply', sensitive: true }], reply)],
          hide,
        ),
      ),
    ).toEqual([]);
  });

  it('keeps a clean reply and drops only its sensitive parent', () => {
    const reply = { type: 'replyContext' } as FeedPostSlice['reason'];
    expect(
      ids(
        filterSensitiveContent(
          [slice([{ id: 'parent', sensitive: true }, { id: 'reply' }], reply)],
          hide,
        ),
      ),
    ).toEqual([['reply']]);
  });
});

describe('filterSensitiveContent — the viewer’s own posts', () => {
  it('keeps them for their author and drops them for anybody else', () => {
    const own = slice([{ id: 'mine', sensitive: true }]);
    Object.assign(own.items[0].post, { user: { id: 'me' } });

    expect(ids(filterSensitiveContent([own], { ...hide, viewerId: 'me' }))).toEqual([['mine']]);
    expect(ids(filterSensitiveContent([own], { ...hide, viewerId: 'other' }))).toEqual([]);
  });
});
