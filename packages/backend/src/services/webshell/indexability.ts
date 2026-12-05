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
import {
  isAdultHandle,
  isAdultHashtag,
  isAdultText,
} from '../moderation/contentClassification/adultLexicon';

/** How many of a hashtag's or an account's newest posts say what it is about. */
export const RECENT_POST_SAMPLE = 20;
/** The share of those that, being adult, keeps the hashtag or the account out. */
const ADULT_SHARE_LIMIT = 0.3;
/**
 * An account also needs this many: one content-warned post of its only two is
 * not what it is about.
 */
const ADULT_ACCOUNT_MIN_POSTS = 3;

/** A remote post saying less than this, that nobody answered, is not worth listing. */
const THIN_POST_WORDS = 40;
/** A remote account with no bio needs this many posts to be worth listing. */
const THIN_PROFILE_POSTS = 3;

type Text = string | null | undefined;

/** A post's words, by what they are. */
export interface PostWords {
  /** One body per rendition. */
  bodies: Text[];
  titles: Text[];
  /** The media's alt text. */
  alts: Text[];
}

/** A post as search eligibility reads it: its flags, its tags and its words. */
export interface SearchPost extends FeedSafetyPostShape, PostWords {}

/** A stored post as {@link SearchPost}. */
export function searchPostOf(record: PostRecord): SearchPost {
  const { content } = record;
  return {
    hashtags: record.hashtags,
    postClassification: record.postClassification,
    metadata: record.metadata,
    federation: record.federation,
    bodies: (content.variants ?? []).map((variant) => variant.text),
    titles: [
      content.title,
      content.article?.title,
      ...(content.variants ?? []).map((variant) => variant.article?.title),
    ],
    alts: (content.media ?? []).map((item) => item.alt),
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
export function searchPostOfRow(row: SearchPostRow, words?: PostWords): SearchPost {
  return {
    hashtags: row.hashtags ?? [],
    postClassification: { sensitive: row.classificationSensitive },
    metadata: { isSensitive: row.metadataIsSensitive },
    federation: { sensitive: row.federationSensitive, spoilerText: row.federationSpoilerText },
    bodies: words?.bodies ?? [],
    titles: [row.contentTitle, row.contentArticleTitle, ...(words?.titles ?? [])],
    alts: words?.alts ?? [],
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
    [post.bodies, post.titles, post.alts].some((texts) =>
      texts.some((text) => Boolean(text) && isAdultText(text as string)),
    )
  );
}

/** {@link isAdultPost} of a stored post. */
export function isAdultRecord(record: PostRecord): boolean {
  return isAdultPost(searchPostOf(record));
}

/**
 * Whether a post's own page may be indexed, given what its author's policy says
 * (`authorSeoPolicy`: public on Mention and Oxy, not opted out of search engines,
 * not an adult account) — the ONE rule the post page's robots and the replies
 * its structured data lists as `comment`s both answer by. A post that is
 * sensitive or adult in itself is served `noindex,nofollow` whoever wrote it.
 */
export function postMayBeIndexed(record: PostRecord, author: { indexable: boolean }): boolean {
  return author.indexable && !isAdultRecord(record);
}

/** Scripts written without spaces: two characters read as about one word. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/gu;
/** Links and mention placeholders say nothing a search could use. */
const NOT_WORDS = /https?:\/\/\S+|\[mention:[^\]]*\]/g;

function wordCount(text: Text): number {
  if (!text) return 0;
  const prose = text.replace(NOT_WORDS, ' ');
  const unspaced = prose.match(UNSPACED)?.length ?? 0;
  const spaced =
    prose.replace(UNSPACED, ' ').match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’]*/gu)?.length ?? 0;
  return spaced + Math.floor(unspaced / 2);
}

/**
 * Whether a REMOTE post is too thin to be a search result: nobody replied, and
 * neither its words (the longest rendition with its title) nor its media's alt
 * text reach {@link THIN_POST_WORDS}. Mention's own posts are never thin.
 */
export function isThinRemotePost(post: SearchPost, replies: number): boolean {
  if (replies > 0) return false;
  const longest = (texts: readonly Text[]) => Math.max(0, ...texts.map(wordCount));
  if (longest(post.bodies) + longest(post.titles) >= THIN_POST_WORDS) return false;
  return post.alts.reduce((total, alt) => total + wordCount(alt), 0) < THIN_POST_WORDS;
}

/**
 * Whether a post row is another server's: it carries an activity id or an actor
 * URI — the boundary nodeinfo and the sitemaps count by (a local post's own
 * content warning also lives on the federation columns).
 */
export function isFederatedPost(post: Pick<PostRecord, 'federation'>): boolean {
  return Boolean(post.federation?.activityId || post.federation?.actorUri);
}

/** {@link isThinRemotePost} of a stored post; false for Mention's own. */
export function isThinRecord(record: PostRecord): boolean {
  return (
    isFederatedPost(record) &&
    isThinRemotePost(searchPostOf(record), record.stats?.commentsCount ?? 0)
  );
}

/** Whether a REMOTE account's page says too little: no bio and hardly a post. */
export function isThinRemoteProfile(bio: Text, posts: number): boolean {
  return !bio?.trim() && posts < THIN_PROFILE_POSTS;
}

/** Whether `adult` of a hashtag's `sampled` newest posts keep it out. */
export function isAdultHashtagShare(adult: number, sampled: number): boolean {
  return sampled > 0 && adult / sampled >= ADULT_SHARE_LIMIT;
}

/** {@link isAdultHashtagShare} for an account's own posts. */
export function isAdultAccountShare(adult: number, sampled: number): boolean {
  return adult >= ADULT_ACCOUNT_MIN_POSTS && isAdultHashtagShare(adult, sampled);
}

/**
 * Whether an account says it is adult: its name, its bio, what it links, or its
 * handles. Each caller hands over the ones it holds — the sitemap builder has no
 * display name for a remote account, only what its actor row stores.
 */
export function isAdultAccount(account: {
  name?: Text;
  bio?: Text;
  links?: readonly Text[] | null;
  /** `name` or `name@server`: the handle, and the actor's preferred username. */
  handles?: readonly Text[];
}): boolean {
  return (
    [account.name, account.bio, ...(account.links ?? [])].some(
      (text) => Boolean(text) && isAdultText(text as string),
    ) ||
    (account.handles ?? []).some((handle) => Boolean(handle) && isAdultHandle(handle as string))
  );
}
