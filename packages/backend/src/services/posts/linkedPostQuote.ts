import { inArray } from 'drizzle-orm';
import type { PostContent } from '@mention/shared-types';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { ownPostLinks } from '../../utils/ownPostLinks';
import { validatePublicShareTarget } from '../../utils/postAccessControl';

/**
 * A LINK TO ONE OF OUR POSTS IS A QUOTE OF IT.
 *
 * Pasting `https://<us>/p/<id>` says the same as pressing Quote, so it is stored
 * the same way: the post's id in `quote_of`. Everything that reads a quote (the
 * embedded card on every client, the quotes count and feed, the author's
 * notification, the federated quote fields, Bluesky's record embed) then works
 * with no rule of its own.
 *
 * The body keeps the link as it was written. Hydration names it in
 * `quotedPostUrls`, so clients draw no card for it and hide it where it stands
 * alone; and if the quoted post is ever deleted (`quote_of` becomes null) the
 * reader still has the reference.
 */

/** Most linked posts looked up for one post: a body of links is one query, never a scan. */
const MAX_LINKED_POSTS = 10;

type LinkingContent = Pick<PostContent, 'text' | 'variants' | 'linkUrl'>;

/** The posts of ours a post links to, in the order it links to them: its link card, then its body. */
export function linkedPostIds(content: LinkingContent | null | undefined): string[] {
  const texts = [
    content?.linkUrl,
    content?.text,
    ...(content?.variants ?? []).map((variant) => variant.text),
  ];
  const ids = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const { postId } of ownPostLinks(text)) ids.add(postId);
  }
  return [...ids].slice(0, MAX_LINKED_POSTS);
}

/**
 * The post a link in `content` quotes, or `null`: the first linked post that may
 * be quoted, by the rule the Quote button obeys. A post that is missing, not
 * public or closed to quotes stays an ordinary link and is never an error,
 * because nobody asked for a quote by name and a refusal would say it exists.
 */
export async function resolveLinkedPostQuote(
  content: LinkingContent | null | undefined,
  options: { exceptPostId?: string } = {},
): Promise<string | null> {
  const ids = linkedPostIds(content).filter((id) => id !== options.exceptPostId);
  if (ids.length === 0) return null;
  const rows = await getDb()
    .select({
      id: posts.id,
      status: posts.status,
      visibility: posts.visibility,
      quotesDisabled: posts.quotesDisabled,
    })
    .from(posts)
    .where(inArray(posts.id, ids));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.find((id) => validatePublicShareTarget(byId.get(id), { action: 'quote' }).ok) ?? null;
}

/**
 * What an edit makes of a post's quote. A quote the author chose with the Quote
 * button has no link in the old body and is never touched; one that came from a
 * link follows the links of the new body.
 */
export async function quoteAfterEdit(
  post: { id: string; quoteOf: string | null; boostOf: string | null; content: LinkingContent },
  nextContent: LinkingContent,
): Promise<string | null> {
  if (post.boostOf) return post.quoteOf;
  if (post.quoteOf) {
    if (!linkedPostIds(post.content).includes(post.quoteOf)) return post.quoteOf;
    if (linkedPostIds(nextContent).includes(post.quoteOf)) return post.quoteOf;
  }
  return resolveLinkedPostQuote(nextContent, { exceptPostId: post.id });
}
