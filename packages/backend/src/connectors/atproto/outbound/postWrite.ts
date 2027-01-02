import {
  canonicalizeLanguageTag,
  type MediaItem,
  type StoredPostContent,
} from '@mention/shared-types';
import { loadPostRecord } from '../../../db/posts/postRepository';
import type { PostRecord } from '../../../db/posts/postRecord';
import { filterFederatablePosts } from '../../../services/federation/publicationPolicy';
import { resolveVariant } from '../../../services/posts/postVariants';
import { postPreviewableUrls, resolveClarityDocuments } from '../../../utils/clarityDocuments';
import { normalizeMentionIds } from '../../../utils/textProcessing';
import { linkedPostIds } from '../../../services/posts/linkedPostQuote';
import { uploadImageUrl, uploadOxyImage } from './blobs';
import { postPageUrl, type RecordFit, wantsLinkBack } from './linkBack';
import { resolveMentionTargets } from './mentions';
import {
  buildEmbed,
  buildPostRecord,
  type ExternalCard,
  MAX_EMBED_IMAGES,
  type UploadedImage,
} from './records';
import { resolvePostRefs, resolveReplyRefs } from './refs';
import { fitPostText, graphemeLength, MAX_POST_GRAPHEMES, renderPostText } from './richText';

/**
 * A local post as the `app.bsky.feed.post` record its author's repository holds
 * (docs/bluesky-native.md#outbound), or why it holds none.
 *
 * The post is read again when its write runs, not when it was queued, so a
 * write always publishes the post as it is now: an edit queued behind its
 * create is already in the create, and a post deleted or made private before
 * its write runs is removed rather than published.
 */

/** What the repository should hold for a post. */
export type PostWrite =
  /** The record to write. */
  | { kind: 'record'; record: Record<string, unknown>; createdAt: Date }
  /** No record: the post is gone or no longer public, so any record of it is deleted. */
  | { kind: 'remove' }
  /** Nothing is written and nothing is deleted (a reply or quote whose subject has no record). */
  | { kind: 'skip'; reason: string };

/** A Clarity card thumbnail at the size a link card shows. */
const CARD_THUMB_VARIANT = 'w640';

/** Whether the content carries something a Bluesky post record has no place for. */
function hasUnsupportedContent(content: StoredPostContent, media: readonly MediaItem[]): boolean {
  return Boolean(
    media.some((item) => item.type === 'gif') ||
      content.article ||
      content.event ||
      content.room ||
      content.podcast ||
      content.job ||
      content.homiioCase ||
      content.vibbrEvent ||
      (content.attachments?.length ?? 0) > 0,
  );
}

async function linkCard(
  token: string,
  post: PostRecord,
  text: string,
): Promise<ExternalCard | undefined> {
  const [url] = postPreviewableUrls(post.content, text);
  if (!url) return undefined;
  const document = (await resolveClarityDocuments([url])).documents.get(url);
  if (!document || (!document.title && !document.description)) return undefined;
  const thumb = document.imageUrl
    ? await uploadImageUrl(token, withVariant(document.imageUrl, CARD_THUMB_VARIANT))
    : null;
  return {
    uri: url,
    title: document.title ?? '',
    description: document.description ?? '',
    ...(thumb ? { thumb } : {}),
  };
}

function withVariant(url: string, variant: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('variant', variant);
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Build the record for `postId`, written by `oxyUserId`'s repository. `token`
 * is the account's access token, for the blobs the record embeds.
 */
export async function buildPostWrite(
  oxyUserId: string,
  postId: string,
  token: string,
): Promise<PostWrite> {
  const post = await loadPostRecord(postId);
  if (!post) return { kind: 'remove' };
  // A boost is a repost record, and someone else's post is theirs to publish.
  if (post.federation != null || post.oxyUserId !== oxyUserId || post.boostOf) {
    return { kind: 'skip', reason: 'not-an-own-post' };
  }
  // The same publication filters as every public protocol surface.
  if ((await filterFederatablePosts([post])).length === 0) return { kind: 'remove' };

  // A reply or a quote goes out only when what it points at has a record, except a
  // quote made from a link: its body still says what it points at.
  let reply: Awaited<ReturnType<typeof resolveReplyRefs>> | undefined;
  if (post.isReply) {
    reply = post.parentPostId ? await resolveReplyRefs(post.parentPostId) : null;
    if (!reply) return { kind: 'skip', reason: 'parent-has-no-record' };
  }
  const quote = post.quoteOf ? (await resolvePostRefs(post.quoteOf))?.ref : undefined;
  if (post.quoteOf && !quote && !linkedPostIds(post.content).includes(post.quoteOf))
    return { kind: 'skip', reason: 'quoted-post-has-no-record' };

  const primary = resolveVariant(post.content);
  const title = !post.isReply && post.content.title ? post.content.title.trim() : '';
  const body = title ? `${title}\n\n${primary.text}` : primary.text;
  const rendered = renderPostText(
    body,
    await resolveMentionTargets(normalizeMentionIds(post.mentions)),
  );

  // A withheld item (Oxy no longer serves its file) goes nowhere, as on ActivityPub.
  const media = (primary.media ?? []).filter((item) => item && !item.withheld);
  const images = media.filter((item) => item.type === 'image');
  const uploaded: UploadedImage[] = [];
  for (const image of images.slice(0, MAX_EMBED_IMAGES)) {
    const blob = await uploadOxyImage(token, image.id, image.sizeBytes);
    if (blob) uploaded.push({ blob, alt: image.alt, width: image.width, height: image.height });
  }
  const card = uploaded.length === 0 ? await linkCard(token, post, primary.text) : undefined;

  const fit: RecordFit = {
    textTooLong: graphemeLength(rendered.text) > MAX_POST_GRAPHEMES,
    hasPoll: Boolean(post.content.pollId || post.content.poll),
    imageCount: images.length,
    imagesLeftOut: Math.min(images.length, MAX_EMBED_IMAGES) - uploaded.length,
    hasVideo: media.some((item) => item.type === 'video'),
    hasUnsupported: hasUnsupportedContent(post.content, media),
  };
  const fitted = fitPostText(
    rendered,
    wantsLinkBack(fit) ? { url: postPageUrl(post.id) } : undefined,
  );
  const language = canonicalizeLanguageTag(primary.tag) ?? post.language;

  return {
    kind: 'record',
    createdAt: post.createdAt,
    record: buildPostRecord({
      text: fitted.text,
      facets: fitted.facets,
      createdAt: post.createdAt,
      langs: language ? [language] : [],
      ...(reply ? { reply } : {}),
      embed: buildEmbed({ quote, images: uploaded, card }),
      sensitive: post.metadata?.isSensitive === true,
    }),
  };
}
