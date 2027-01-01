import type { HydratedPostSummary, ReplyFeedItem } from '@mention/shared-types/post';
import { createContext } from 'react';
import { displayNameOrHandle } from '@/utils/displayName';

type Parent = Pick<HydratedPostSummary, 'id' | 'user' | 'viewerState'>;
type Reply = Pick<
  ReplyFeedItem,
  'id' | 'parentPostId' | 'replyContext' | 'pinned' | 'creatorHeart'
>;

/** A reply feed can include descendants of a thread continuation. The root's
 * management permission applies only to a direct child of that same root. */
export const ReplyThreadContext = createContext<Parent | null>(null);

export function replyHighlight(parent: Parent | null, reply: Reply) {
  if (!parent?.id || !reply.id || !reply.parentPostId) return undefined;
  const direct = reply.parentPostId === parent.id;
  // A deeper reply may also have a heart. Attribute it only to the actual
  // parent author when hydration disclosed that identity to this viewer.
  const author = direct ? parent.user : reply.replyContext?.parentAuthor;
  if (!direct && (!reply.creatorHeart || !author)) return undefined;
  const handle = author?.username;
  return {
    parentId: reply.parentPostId,
    replyId: reply.id,
    name: displayNameOrHandle(author?.name?.displayName, handle ? `@${handle}` : ''),
    canManage: direct && parent.viewerState?.isOwner === true,
    pinned: direct && reply.pinned === true,
    creatorHeart: reply.creatorHeart === true,
  };
}

export type ReplyHighlight = NonNullable<ReturnType<typeof replyHighlight>>;
