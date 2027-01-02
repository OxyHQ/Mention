import { channelLinks, directLinks, messageLinks, shareLinks } from '@oxy.so/allo-sdk/links';
import { chatLinks } from '../alloLinks';
import { chatHandoff, chatHref } from '../chatNavigation';

it('keeps direct and channel anchors in web and native links', () => {
  const message = messageLinks('trip-2', 'event_1')!;
  const post = channelLinks('News', 'event_01')!;
  expect(chatHandoff(message)).toBe('/chat/trip-2?messageId=event_1');
  expect(chatHandoff(post)).toBe('/chat/ch/news?postId=event_01');
  expect(chatLinks({ screen: 'conversation', id: 'trip-2', messageId: 'event_1' })).toEqual(
    message,
  );
  expect(chatLinks({ screen: 'channel', handle: 'News', postId: 'event_01' })).toEqual(post);
  expect(chatLinks({ screen: 'conversation', id: 'trip-2', messageId: '../x' })).toBeNull();
});

it('preserves percent escapes, emoji and ampersands as a draft and never accepts redirect parameters', () => {
  const text = 'https://mention.org/t/a%20b?param=%26&to=guest + 🔑';
  const direct = directLinks('user-001', text)!;
  const share = shareLinks(text, ['one', 'two', 'one'])!;
  const route = new URL(
    chatHandoff({ ...share, web: share.web + '&redirect=https://invalid.example' })!,
    'https://mention.org',
  );
  expect(route.pathname).toBe('/chat');
  expect(Object.fromEntries(route.searchParams)).toEqual({ compose: '1', text, to: 'one,two' });
  expect(chatHandoff(direct)).toBe('/chat/user-001?text=' + encodeURIComponent(text));
  expect(chatHandoff({ app: '', web: 'https://allo.you/' })).toBe('/chat');
});

it.each([
  'invalid',
  'https://allo.you.invalid/c/name',
  'https://name@allo.you/c/name',
  'https://allo.you/c/a/b/c',
  'https://allo.you/c/x%2Fz',
  'https://allo.you/ch/name/short',
  'https://allo.you/share?text=',
  'https://allo.you/share?text=%20',
  'https://allo.you/c/name/',
  'https://allo.you/settings',
])('rejects unrecognized destinations (%s)', (web) => {
  expect(chatHandoff({ web, app: '' })).toBeNull();
});

it('routes SDK destinations and keeps private account administration out of Mention', () => {
  expect(chatHref({ screen: 'inbox' })).toBe('/chat');
  expect(chatHref({ screen: 'compose' })).toBe('/chat?compose=1');
  expect(chatHref({ screen: 'settings' })).toBeNull();
  expect(chatHref({ screen: 'channel', handle: 'News' })).toBe('/chat/ch/news');
  expect(chatHref({ screen: 'channel', handle: '../x' })).toBeNull();
  expect(chatHref({ screen: 'conversation', id: 'bad/id' })).toBeNull();
  expect(chatHref({ screen: 'conversation', id: 'abc', messageId: 'bad/id' })).toBe('/chat/abc');
});
