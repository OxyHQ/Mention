/**
 * Allo's Expo client owns this URL contract (packages/frontend/lib/links.ts
 * in Allo). Only the chosen destination and an explicit draft leave Mention.
 * Authentication and the final send stay in Allo.
 */
export interface AlloLinks {
  app: string;
  web: string;
}

function links(path: string): AlloLinks {
  return { app: `allo://${path}`, web: `https://allo.you/${path}` };
}

export const alloInbox = links('');

export function validAlloId(value: string) {
  return /^[A-Za-z0-9_-]+$/.test(value);
}

function draft(text: string | undefined) {
  // Cap by Unicode code points. A malformed incoming surrogate must not
  // prevent navigation or split an emoji when encodeURIComponent runs.
  const bounded = Array.from(text?.trim() ?? '')
    .slice(0, 4096)
    .join('');
  return encodeURIComponent(bounded.replace(/[\ud800-\udfff]/gu, '\uFFFD'));
}

export function alloDirectLinks(id?: string | null, text?: string) {
  const account = typeof id === 'string' ? id.trim() : '';
  if (!validAlloId(account)) return null;
  const message = draft(text);
  return links(`c/${account}${message ? `?text=${message}` : ''}`);
}

export function alloChannelLinks(handle?: string) {
  const channel = typeof handle === 'string' ? handle.trim().toLowerCase().replace(/^@/, '') : '';
  return /^[a-z0-9_]{3,32}$/.test(channel) ? links(`ch/${channel}`) : null;
}

export function alloShareLinks(text: string, ids: readonly string[] = []) {
  const message = draft(text);
  if (!message) return null;
  const recipients = [...new Set(ids.map((id) => id.trim()).filter(validAlloId))].slice(0, 20);
  return links(`share?text=${message}${recipients.length ? `&to=${recipients.join(',')}` : ''}`);
}

export function alloStoreUrl(platform: string, listings: { ios?: string; android?: string }) {
  const url = (
    platform === 'ios' ? listings.ios : platform === 'android' ? listings.android : undefined
  )?.trim();
  return url?.startsWith('https://') ? url : undefined;
}
