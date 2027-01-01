import {
  alloInbox,
  alloDirectLinks,
  alloChannelLinks,
  alloShareLinks,
  alloStoreUrl,
} from '../alloLinks';
import { redirectSystemPath } from '@/app/+native-intent';
import { notificationSubjectHref } from '@/utils/notificationRoute';

it('targets the active Allo inbox, direct draft and public channel on web and native', () => {
  expect(alloInbox).toEqual({ app: 'allo://', web: 'https://allo.you/' });
  expect(alloDirectLinks('  user-id  ', ' Hi & you? +\n#2 ')).toEqual({
    web: 'https://allo.you/c/user-id?text=Hi%20%26%20you%3F%20%2B%0A%232',
    app: 'allo://c/user-id?text=Hi%20%26%20you%3F%20%2B%0A%232',
  });
  expect(alloChannelLinks('lago')).toEqual({
    app: 'allo://ch/lago',
    web: 'https://allo.you/ch/lago',
  });
  expect(alloDirectLinks('user_01', ' ')?.app).toBe('allo://c/user_01');
  expect(alloStoreUrl('ios', { ios: 'javascript:alert(1)' })).toBeUndefined();
});

it.each(['', '../other', 'a/b', 'account?x', 'a@b', 'user%2Fadmin', 'me,other'])(
  'rejects invalid address %s',
  (id) => {
    expect(alloDirectLinks(id)).toBeNull();
    expect(alloChannelLinks(id)).toBeNull();
  },
);

it('normalizes the channel handle and uses the channel limits independently of direct IDs', () => {
  expect(alloChannelLinks(' @LaGo_01 ')).toEqual(alloChannelLinks('lago_01'));
  expect(alloChannelLinks('sky')?.app).toBe('allo://ch/sky');
  expect(alloChannelLinks('s'.repeat(32))?.web).toBe(`https://allo.you/ch/${'s'.repeat(32)}`);
  for (const invalid of ['ab', 'a-b', '@@double', 's'.repeat(33)]) {
    expect(alloChannelLinks(invalid)).toBeNull();
  }
});

it('bounds drafts by code points and preserves only valid recipient suggestions in order', () => {
  expect(alloShareLinks(' ')).toBeNull();
  expect(alloShareLinks('Link 🔒', ['one', ' two ', 'one', '//x', 'bad,user'])).toEqual({
    app: 'allo://share?text=Link%20%F0%9F%94%92&to=one,two',
    web: 'https://allo.you/share?text=Link%20%F0%9F%94%92&to=one,two',
  });
  const ids = Array.from({ length: 23 }, (_, n) => String(n));
  const link = alloShareLinks('🎥'.repeat(4097), ids);
  const params = new URL(link?.web ?? '').searchParams;
  expect(params.get('text')).toBe('🎥'.repeat(4096));
  expect(params.get('to')).toBe(ids.slice(0, 20).join(','));
});

it('routes chat requests and old addresses without forwarding tracking or session parameters', () => {
  expect(notificationSubjectHref({ type: 'chat_request' })).toBe('/chat');
  expect(redirectSystemPath({ path: 'mention://messages', initial: true })).toBe('/chat');
  expect(
    redirectSystemPath({
      path: 'https://mention.org/messages/abc_1?token=ignored',
      initial: false,
    }),
  ).toBe('/chat/abc_1');
});
