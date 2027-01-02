import type { AlloDestination } from '@oxy.so/allo-sdk/react';
import { channelHandle, channelLinks, draft, recipients, validId } from '@oxy.so/allo-sdk/links';
import type { AlloLinks } from './alloLinks';

// Translate Allo's typed destinations into Mention routes. Administration
// and calling remain on Allo's own origin.
export function chatHref(target: AlloDestination) {
  switch (target.screen) {
    case 'inbox':
      return '/chat' as const;
    case 'compose':
      return '/chat?compose=1' as const;
    case 'channel': {
      const channel = channelHandle(target.handle);
      return channel ? (`/chat/ch/${channel}` as const) : null;
    }
    case 'conversation': {
      if (!validId(target.id)) return null;
      const message = validId(target.messageId) ? `?messageId=${target.messageId}` : '';
      return `/chat/${target.id}${message}` as const;
    }
    default:
      return null;
  }
}

// Map only SDK destinations. Tracking and redirect parameters must never
// follow a share into the chat, including from a restored or malformed URL.
export function chatHandoff(links: AlloLinks) {
  let url: URL;
  try {
    url = new URL(links.web);
  } catch {
    return null;
  }
  if (url.origin !== 'https://allo.you' || url.username || url.password) return null;
  if (url.pathname === '/') return '/chat' as const;
  const [prefix, id, anchor, ...rest] = url.pathname.slice(1).split('/');
  if (rest.length || (anchor !== undefined && !validId(anchor))) return null;
  if (prefix === 'ch') {
    const handle = channelHandle(id);
    if (!handle || !channelLinks(handle, anchor)) return null;
    return anchor
      ? (`/chat/ch/${handle}?postId=${anchor}` as const)
      : (`/chat/ch/${handle}` as const);
  }
  if (prefix === 'c' && validId(id) && anchor) {
    return chatHref({ screen: 'conversation', id, messageId: anchor });
  }
  const text = draft(url.searchParams.get('text'));
  if (url.pathname === '/share' && text) {
    const to = recipients(url.searchParams.get('to'));
    const query = new URLSearchParams({ text });
    if (to.length) query.set('to', to.join(','));
    return `/chat?compose=1&${query}` as const;
  }
  if (prefix !== 'c' || !validId(id)) return null;
  return text
    ? (`/chat/${id}?text=${encodeURIComponent(text)}` as const)
    : (`/chat/${id}` as const);
}
