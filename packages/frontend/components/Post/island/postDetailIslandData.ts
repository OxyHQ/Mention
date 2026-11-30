/**
 * Post detail's thread as the `PostDetailIsland` Compose island takes it (Bloom ADR 0003):
 * the focused post (`FocalPost`), the thread above it and the replies under it, each a
 * `ThreadRow` with the lines `PostItem` draws for it. `Sources/PostDetailIsland/PostDetailData.bloom`
 * declares the same shapes. The thread flags are derived exactly as `renderFeedRow` and
 * `PostItem` derive them, so the island draws the connector React Native draws.
 */
import type { HydratedPost, PostEngagementSummary } from '@mention/shared-types';
import type { TFunction } from 'i18next';
import { formatFullTimestamp } from '@/utils/dateUtils';
import { reportableReplyPermission } from '@/utils/postReplies';
import { feedRowKey, type FeedRow } from '@/components/Feed/feedRows';
import {
  islandPost,
  type FeedIslandPost,
  type IslandPostOptions,
} from '@/components/Feed/island/feedIslandData';

export interface IslandRowThread {
  fromAbove: boolean;
  below: boolean;
  closed: boolean;
  separator: boolean;
}

export interface IslandThreadRow {
  id: string;
  post: FeedIslandPost;
  thread: IslandRowThread;
  depth: number;
  continuing: number[];
  endsGroup: boolean;
  more?: string;
}

export interface IslandFocalStat {
  key: string;
  count: number;
  label: string;
}

export interface IslandFocalPost {
  post: FeedIslandPost;
  timestamp: string;
  stats: IslandFocalStat[];
  restrictions: string[];
}

export interface PostDetailIslandProps {
  focal?: IslandFocalPost;
  ancestors: IslandThreadRow[];
  replies: IslandThreadRow[];
  topInset: number;
  bottomInset: number;
  /** Whether videos play without sound (`useVideoMuteStore`). */
  videoMuted: boolean;
}

/** The post a row draws: a boost's original. */
function shownOf(item: HydratedPost): HydratedPost {
  return (item.boost?.originalPost ?? item) as HydratedPost;
}

/**
 * The focused post (PostItem's `isPostDetail`, and `PostDetailStats` under it): the whole body,
 * the absolute time, and every count the author publishes, zeroes included (`null`: hidden).
 */
export function islandFocalPost(
  post: HydratedPost,
  t: TFunction,
  hasAncestors: boolean,
  reader?: IslandPostOptions['reader'],
): IslandFocalPost {
  const shown = post;
  const engagement = shown.engagement as PostEngagementSummary | undefined;
  const metadata = shown.metadata as { createdAt?: string; quotesDisabled?: boolean } | undefined;
  const stats: IslandFocalStat[] = [];
  const push = (key: string, count: number | null | undefined) => {
    if (count === null) return;
    const value = count ?? 0;
    stats.push({ key, count: value, label: t(`post.stats.${key}`, { count: value }) });
  };
  push('likes', engagement?.likes);
  push('reposts', engagement?.reposts);
  push('quotes', metadata?.quotesDisabled ? null : engagement?.quotes);
  push('saves', engagement?.saves);
  const restrictions: string[] = [];
  const permission = reportableReplyPermission(shown);
  if (permission?.includes('nobody')) restrictions.push(t('post.restrictions.repliesOff'));
  else if (permission?.length && !permission.includes('anyone'))
    restrictions.push(t('post.restrictions.repliesLimited'));
  if (metadata?.quotesDisabled) restrictions.push(t('post.restrictions.quotesOff'));
  return {
    post: islandPost(shown, {
      isBoost: false,
      parentShownAbove: hasAncestors,
      whole: true,
      reader,
    }),
    timestamp: formatFullTimestamp(metadata?.createdAt ?? ''),
    stats,
    restrictions,
  };
}

/**
 * The thread above the focused post, root first, as `PostDetailScreen` draws it: each ancestor
 * draws its line down from its avatar (`isThreadParent`), each below the root takes the line from
 * above (`isThreadChild`), and all close onto the next (`attachedBelow`).
 */
export function islandAncestors(
  ancestors: readonly HydratedPost[],
  reader?: IslandPostOptions['reader'],
): IslandThreadRow[] {
  return ancestors.map((ancestor, index) => {
    const shown = shownOf(ancestor);
    return {
      id: `ancestor:${shown.id}`,
      post: islandPost(shown, { parentShownAbove: index > 0, reader }),
      thread: { fromAbove: index > 0, below: true, closed: true, separator: false },
      depth: 0,
      continuing: [],
      endsGroup: false,
    };
  });
}

/** The replies under the focused post: the feed's rows (`buildFeedRows`, threaded or not). */
export function islandReplies(
  rows: readonly FeedRow[],
  t: TFunction,
  reader?: IslandPostOptions['reader'],
): IslandThreadRow[] {
  const out: IslandThreadRow[] = [];
  for (const row of rows) {
    if (row.kind !== 'post' || !row.item?.id) continue;
    const item = row.item as HydratedPost;
    const shown = shownOf(item);
    const boost = item.boost;
    const reposter = row.headReposter ?? (boost?.originalPost ? boost.actor : undefined);
    // renderFeedRow's flags.
    const showThreadLink = row.isIncompleteThread && row.isThreadLastChild;
    const showMoreReplies = row.isIncompleteThread && row.truncatedChildCount > 0;
    const branch = row.replyBranch;
    const attachedBelow = showThreadLink || Boolean(branch && !branch.endsGroup);
    const hideSeparator = Boolean(branch);
    // PostItem's: a thread row or one with something attached below closes onto it.
    const closed =
      row.isThreadParent || (row.isThreadChild && !row.isThreadLastChild) || attachedBelow;
    out.push({
      id: feedRowKey(row),
      post: islandPost(shown, {
        reposter: row.repostShownAbove ? undefined : reposter,
        isBoost: Boolean(boost?.originalPost),
        parentShownAbove: row.isThreadChild,
        reader,
      }),
      thread: {
        fromAbove: row.isThreadChild,
        below: row.isThreadParent,
        closed,
        separator: !closed && !hideSeparator,
      },
      depth: row.nestingDepth,
      continuing: branch?.continuingDepths ?? [],
      endsGroup: Boolean(branch?.endsGroup),
      ...(showMoreReplies
        ? { more: t('post.viewConversation', { defaultValue: 'View conversation' }) }
        : showThreadLink
          ? { more: 'Show this thread' }
          : {}),
    });
  }
  return out;
}

/** The post a row of the island drew, by id, for an intent to act on. */
export function postDetailPostById(
  focal: HydratedPost | null | undefined,
  ancestors: readonly HydratedPost[],
  rows: readonly FeedRow[],
  id: string,
): HydratedPost | undefined {
  const all: HydratedPost[] = [];
  if (focal) all.push(focal);
  all.push(...ancestors);
  for (const row of rows) if (row.kind === 'post' && row.item) all.push(row.item as HydratedPost);
  for (const item of all) {
    const shown = shownOf(item);
    if (shown.id === id) return shown;
    if (shown.quotedPost?.id === id) return shown.quotedPost as HydratedPost;
  }
  return undefined;
}
