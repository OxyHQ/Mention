import type { HydratedPost } from '@mention/shared-types';
import { handleKey } from '@mention/shared-types/handle';
import { getNormalizedUserId, normalizeUserIdentity, type User } from '@oxy.so/core';
import { isPublicProfileHandle } from '@/utils/publicProfileHandle';

/**
 * Public data the server resolved while building this document, read from the
 * inert `<script type="application/json" id="mention-bootstrap">` it injects
 * (`packages/backend/src/services/webshell/webShellRenderer.ts`, `ShellBootstrap`).
 *
 * The document is publicly cached, so this is only ever what an anonymous
 * caller can read, and possibly a few minutes old: callers use it as a FLOOR
 * while their own request is in flight, never as the answer.
 */
interface DocumentBootstrap {
  profile?: { handle?: unknown; data?: unknown };
  post?: { id?: unknown; data?: unknown };
}

const ELEMENT_ID = 'mention-bootstrap';

let parsed: DocumentBootstrap | null | undefined;

function readBootstrap(): DocumentBootstrap | null {
  if (parsed !== undefined) return parsed;
  parsed = null;
  const element = typeof document === 'undefined' ? null : document.getElementById(ELEMENT_ID);
  if (!element?.textContent) return parsed;
  try {
    const value: unknown = JSON.parse(element.textContent);
    if (value && typeof value === 'object') parsed = value as DocumentBootstrap;
  } catch {
    // A malformed block is simply absent: the page fetches as it always did.
  }
  return parsed;
}

/**
 * The public profile this document was served for, when the route asks for the
 * same handle and the payload passes the same public-route rule the page applies
 * to a fetched profile (canonical username or an Oxy-proven alias).
 */
export function bootstrapProfileFor(handle: string): User | null {
  const profile = readBootstrap()?.profile;
  if (!profile || typeof profile.handle !== 'string') return null;
  if (handleKey(profile.handle) !== handleKey(handle)) return null;
  const data = profile.data;
  if (!data || typeof data !== 'object' || !getNormalizedUserId(data as User)) return null;
  const user = normalizeUserIdentity(data as User);
  return isPublicProfileHandle(handle, user.username, data) ? user : null;
}

/** Whether the document's post has been handed out (once per document). */
let postTaken = false;

/**
 * The post this document was served for, as `GET /feed/item/<id>` answers an
 * anonymous reader, built by the server for THIS document. Unlike the profile
 * above it is the answer, not a floor: callers take it only where they would
 * have read the same endpoint anonymously. Handed out ONCE, so a later read of
 * the same post (a revalidation, a second visit in this tab) asks the server.
 */
export function takeBootstrapPost(id: string): HydratedPost | null {
  if (postTaken) return null;
  const post = readBootstrap()?.post;
  if (!post || typeof post.id !== 'string' || post.id !== id) return null;
  const data = post.data as Partial<HydratedPost> | undefined;
  if (!data || typeof data !== 'object' || String(data.id) !== id || !data.user?.id) return null;
  postTaken = true;
  return data as HydratedPost;
}

export const __documentBootstrapForTests = {
  reset: () => {
    parsed = undefined;
    postTaken = false;
  },
};
