import type { HydratedStory, StoryTrayUser } from '@mention/shared-types/story';
import { activeStories, firstStory, markSeen, storyContent, storyPosition } from '../tray';

const NOW = Date.UTC(2026, 10, 20);
const story = (id: string, fields?: Partial<HydratedStory>): HydratedStory => ({
  id,
  kind: 'text',
  text: id,
  audience: 'everyone',
  fit: 'cover',
  createdAt: new Date(NOW - 1000).toISOString(),
  expiresAt: new Date(NOW + 8000).toISOString(),
  overlays: [],
  seen: false,
  liked: false,
  ...fields,
});

const group = (id: string, items: HydratedStory[], isOwn = false): StoryTrayUser => ({
  user: { id, name: { displayName: id } },
  items,
  isOwn,
  allSeen: false,
  closeFriends: false,
});

it('expires stale items while offline and updates the close-friends ring in server order', () => {
  const source = [
    group('me', [story('own')], true),
    group('stale', [story('old', { expiresAt: new Date(NOW).toISOString() })]),
    group('invalid', [story('bad', { expiresAt: '?' })]),
    group('ada', [
      story('older', { audience: 'close_friends', seen: true }),
      story('active', { expiresAt: new Date(NOW + 4000).toISOString(), audience: 'close_friends' }),
      story('recent'),
    ]),
    group('max', [story('other')]),
  ];
  const { users, nextExpiry } = activeStories(source, NOW);
  expect(nextExpiry).toBe(NOW + 4000);
  expect(users.map((user) => user.user.id)).toEqual(['me', 'ada', 'max']);
  expect(users[0].allSeen).toBe(true);
  expect(users[1].closeFriends).toBe(true);
  expect(firstStory(users[1])).toEqual({ author: 'ada', item: 'active' });
  const later = activeStories(source, nextExpiry);
  expect(later.users[1].closeFriends).toBe(false);
  expect(firstStory(later.users[1])?.item).toBe('recent');
  expect(activeStories(source, NOW + 8000)).toEqual({ users: [], nextExpiry: Infinity });
});

it('applies only acknowledged receipts, skips own stories and keeps the current selection stable', () => {
  const users = [
    group('me', [story('own')], true),
    group('ada', [story('one', { audience: 'close_friends' }), story('two')]),
    group('max', [story('other')]),
  ];
  const updated = markSeen(users, new Set(['own', 'one', 'two']));
  expect(updated[0]).toBe(users[0]);
  expect(updated[2]).toBe(users[2]);
  expect(updated[1]).toMatchObject({ allSeen: true, closeFriends: false });
  expect(users[1].items[0].seen).toBe(false);
  expect(firstStory(updated[1])).toEqual({ author: 'ada', item: 'one' });
});

it('moves across users and never substitutes a different story when a selection disappears', () => {
  const a = group('ada', [story('one'), story('two')]);
  const b = group('bob', [story('seen', { seen: true }), story('new')]);
  const users = [a, b];
  const first = storyPosition(users, firstStory(a));
  expect(first?.previous).toBeNull();
  const second = storyPosition(users, first?.next ?? null);
  expect(second?.item.id).toBe('two');
  expect(second?.next).toEqual({ author: 'bob', item: 'new' });
  expect(storyPosition(users, firstStory(b))?.next).toBeNull();
  expect(storyPosition(users, { author: 'bob', item: 'seen' })?.previous).toEqual({
    author: 'ada',
    item: 'two',
  });
  expect(storyPosition([b], firstStory(a))).toBeNull();
  expect(storyPosition([group('ada', [story('replacement')])], firstStory(a))).toBeNull();
  expect(storyPosition([b, a], firstStory(a))?.item.id).toBe('one');
});

it('never falls back to a private URL, poster or caption for hidden or unavailable content', () => {
  const media = {
    url: 'https://example.invalid/private',
    posterUrl: 'https://example.invalid/still',
  };
  expect(storyContent(story('hidden', { ...media, kind: 'video', revealed: false }))).toEqual({
    kind: 'hidden',
  });
  expect(
    storyContent(
      story('gone', { ...media, kind: 'post', sharedPost: { id: 'p', available: false } }),
    ),
  ).toEqual({ kind: 'unavailable' });
  expect(storyContent(story('missing', { kind: 'image' }))).toEqual({ kind: 'unavailable' });
  expect(storyContent(story('photo', { ...media, kind: 'image', alt: 'Lake' }))).toMatchObject({
    kind: 'image',
    url: media.url,
    alt: 'Lake',
  });
  expect(storyContent(story('video', { ...media, kind: 'video' }))).toMatchObject({
    kind: 'video',
    poster: media.posterUrl,
  });
  expect(
    storyContent(
      story('quote', { kind: 'post', sharedPost: { id: 'p', available: true, text: 'Quote' } }),
    ),
  ).toEqual({ kind: 'text', text: 'Quote' });
});
