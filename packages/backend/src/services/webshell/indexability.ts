/**
 * What of the content itself keeps a public page out of search engines — the ONE
 * answer the page head, the first frame and every sitemap builder read.
 *
 * It sits beside the account's own choices (`mentionProfileSeoPolicy`) and the
 * row-level rules the sitemaps query by (`indexablePost`): those say who may be
 * listed, this reads what they wrote. Pure: each caller hands over what it read.
 */

import type { PostRecord } from '../../db/posts/postRecord';
import { type FeedSafetyPostShape, requiresContentWarning } from '../../mtn/feed/feedSafety';
import { isAdultHashtag, isAdultText } from '../moderation/contentClassification/adultLexicon';

/** How many of a hashtag's or an account's newest posts say what it is about. */
export const RECENT_POST_SAMPLE = 20;
/** The share of those that, being adult, keeps the hashtag or the account out. */
const ADULT_SHARE_LIMIT = 0.3;
/**
 * An account also needs this many: one content-warned post of its only two is
 * not what it is about.
 */
const ADULT_ACCOUNT_MIN_POSTS = 3;

/** A post as search eligibility reads it: its flags, its tags and its words. */
export interface SearchPost extends FeedSafetyPostShape {
  /** Every rendition's body and titles, and the media's alt text. */
  texts: readonly (string | null | undefined)[];
}

/** A stored post as {@link SearchPost}. */
export function searchPostOf(record: PostRecord): SearchPost {
  const { content } = record;
  return {
    hashtags: record.hashtags,
    postClassification: record.postClassification,
    metadata: record.metadata,
    federation: record.federation,
    texts: [
      content.title,
      content.article?.title,
      ...(content.variants ?? []).flatMap((variant) => [variant.text, variant.article?.title]),
      ...(content.media ?? []).map((item) => item.alt),
    ],
  };
}

/** The `posts` columns {@link searchPostOfRow} reads. */
export interface SearchPostRow {
  hashtags: string[] | null;
  classificationSensitive?: boolean | null;
  metadataIsSensitive?: boolean | null;
  federationSensitive?: boolean | null;
  federationSpoilerText?: string | null;
  contentTitle: string | null;
  contentArticleTitle: string | null;
}

/** {@link searchPostOf} from the columns of a row and the words read beside it. */
export function searchPostOfRow(row: SearchPostRow, texts: readonly string[] = []): SearchPost {
  return {
    hashtags: row.hashtags ?? [],
    postClassification: { sensitive: row.classificationSensitive },
    metadata: { isSensitive: row.metadataIsSensitive },
    federation: { sensitive: row.federationSensitive, spoilerText: row.federationSpoilerText },
    texts: [row.contentTitle, row.contentArticleTitle, ...texts],
  };
}

/**
 * Whether a post is sensitive or adult, and so is neither indexed nor quoted on
 * a page that is: flagged by anyone, behind a content warning, or saying so in
 * its words or its hashtags.
 */
export function isAdultPost(post: SearchPost): boolean {
  return (
    requiresContentWarning(post) ||
    (post.hashtags ?? []).some(isAdultHashtag) ||
    post.texts.some((text) => Boolean(text) && isAdultText(text as string))
  );
}

/** {@link isAdultPost} of a stored post. */
export function isAdultRecord(record: PostRecord): boolean {
  return isAdultPost(searchPostOf(record));
}

/** Whether `adult` of a hashtag's `sampled` newest posts keep it out. */
export function isAdultHashtagShare(adult: number, sampled: number): boolean {
  return sampled > 0 && adult / sampled >= ADULT_SHARE_LIMIT;
}

/** {@link isAdultHashtagShare} for an account's own posts. */
export function isAdultAccountShare(adult: number, sampled: number): boolean {
  return adult >= ADULT_ACCOUNT_MIN_POSTS && isAdultHashtagShare(adult, sampled);
}

/** Whether an account says it is adult: its name, its bio or what it links. */
export function isAdultAccount(account: {
  name?: string | null;
  bio?: string | null;
  links?: readonly (string | null | undefined)[] | null;
}): boolean {
  return [account.name, account.bio, ...(account.links ?? [])].some(
    (text) => Boolean(text) && isAdultText(text as string),
  );
}
