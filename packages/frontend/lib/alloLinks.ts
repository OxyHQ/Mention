import {
  channelLinks,
  directLinks,
  messageLinks,
  inboxLinks,
  shareLinks,
  validId,
} from '@oxy.so/allo-sdk/links';

// Only URL helpers are part of native Mention. Web loads the chat surface on entry.
export type AlloLinks = typeof inboxLinks;
export {
  inboxLinks as alloInbox,
  directLinks as alloDirectLinks,
  channelLinks as alloChannelLinks,
  shareLinks as alloShareLinks,
  validId as validAlloId,
};

export type ChatTarget =
  | { screen: 'inbox' }
  | { screen: 'conversation'; id: string; messageId?: string; text?: string }
  | { screen: 'channel'; handle: string; postId?: string }
  | { screen: 'compose'; text?: string; to?: string };

export function chatLinks(target: ChatTarget) {
  switch (target.screen) {
    case 'inbox':
      return inboxLinks;
    case 'conversation':
      return target.messageId !== undefined
        ? messageLinks(target.id, target.messageId)
        : directLinks(target.id, target.text);
    case 'channel':
      return channelLinks(target.handle, target.postId);
    case 'compose':
      return target.text
        ? shareLinks(target.text, typeof target.to === 'string' ? target.to.split(',') : undefined)
        : inboxLinks;
  }
}

export function alloStoreUrl(platform: string, listings: { ios?: string; android?: string }) {
  const url = (
    platform === 'ios' ? listings.ios : platform === 'android' ? listings.android : undefined
  )?.trim();
  return url?.startsWith('https://') ? url : undefined;
}
