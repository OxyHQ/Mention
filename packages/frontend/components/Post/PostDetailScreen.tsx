import { commerceService } from '@/services/commerceService';
import { FeedSkeleton } from '@/components/loading/ContentSkeleton';
import { useEffect, useState, useMemo, useCallback, useRef, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';
import { Button as LanguageButton, Embed, Icon } from '@oxy.so/bloom-language';
import { screen } from '@oxy.so/bloom-language/router';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@oxy.so/bloom/accordion';
import { RiAlertLine } from '@oxy.so/bloom/icons/RiAlertLine';
import { RiEqualizerLine } from '@oxy.so/bloom/icons/RiEqualizerLine';
import { useRouter } from '@/lib/navigation/router';
import { usePostReadAccess } from '@/hooks/usePostReadAccess';
import { EmptyState } from '@/components/common/EmptyState';
import PostItem from '@/components/Feed/PostItem';
import { useOpenPostEngagement } from '@/components/Post/postEngagementContext';
import Feed from '@/components/Feed/Feed';
import { PostReplyFooter } from './PostReplyFooter';
import { usePostOwnsNavigation } from './PostReplyNavigationContext';
import { CompactReplyComposer } from './CompactReplyComposer';
import { useScreenBack, useScreenEntered } from '@oxy.so/bloom/screen';
import {
  useThreadPreferences,
  useThreadPreferencesStore,
  SORT_TO_API,
} from '@/hooks/useThreadPreferences';
import { prefetchFeed } from '@/data/feeds';
import { Post } from '@/data/posts';
import {
  applyServerViewCounts,
  getCachedAncestorChain,
  usePostsStore,
  usePostSelector,
} from '@/stores/postsStore';
import { presentSheet } from '@/utils/sheet';
import ReplyPreferencesSheet from '@/components/ReplyPreferencesSheet';
import type { FeedType, HydratedPost, Reply, FeedBoost as Boost } from '@mention/shared-types';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { insightsService } from '@/services/insightsService';
import { feedService } from '@/services/feedService';
import { socketService } from '@/services/socketService';
import { SEO } from '@/components/SEO';
import { WEB_BASE_URL } from '@/config';
import { readServerSEO } from '@/lib/seoHandoff';
import { isPrivateMention, postAcceptsReplies } from '@/utils/postReplies';
import { createLogger } from '@oxy.so/core/logger';
import { getFollowingCachedPost } from '@/modules/mention-widgets';
import { useAfterFirstFrame } from '@/hooks/useAfterFirstFrame';

import {
  Admonition as LAdmonition,
  Button as LButton,
  Embed as LEmbed,
  Icon as LIcon,
  RawText,
  Text as LText,
  VStack,
  toElement,
} from '@oxy.so/bloom-language';

type PostDetailEntity = HydratedPost | Reply | Boost;

const postDetailLogger = createLogger('PostDetail');

/**
 * Post detail drawn by the `PostDetailIsland` Compose island (Bloom ADR 0003): a bundle built
 * with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1` only. Inlined at bundle time; without it the branch is
 * dead.
 */
const ISLAND_FEED = Platform.OS !== 'web' && process.env.EXPO_PUBLIC_BLOOM_ISLAND_FEED === '1';

/** Breathing room (px) below the last reply, before the pinned composer / screen edge. */
const FEED_BOTTOM_PADDING = 16;

/**
 * `next`, or `current` when it holds the same entities in the same order, so a
 * state update with an equal chain renders nothing.
 */
function sameEntities(current: PostDetailEntity[], next: PostDetailEntity[]): PostDetailEntity[] {
  return current.length === next.length && current.every((entity, i) => entity === next[i])
    ? current
    : next;
}

interface PostDetailScreenProps {
  postId: string;
  onBack?: () => void;
}

/**
 * Read the replies for the route's post while the post itself and the viewer's
 * supervision are still loading, so the three requests leave together instead
 * of one after another. Data only: nothing renders until the screen's access
 * gate allows it, and the server re-checks the viewer on every read.
 */
function usePrefetchReplies(postId: string) {
  const { user, isAuthenticated, isAuthResolved, canUsePrivateApi } = useAuth();
  const sortOrder = useThreadPreferencesStore((state) => state.sortOrder);
  const treeView = useThreadPreferencesStore((state) => state.treeView);
  const sortLoaded = useThreadPreferencesStore((state) => state.loaded);
  const viewerId = isAuthenticated ? user?.id : undefined;
  // The same viewer the feed will read for: resolved, and signed in with a
  // usable session or signed out.
  const viewerReady = isAuthResolved && (isAuthenticated ? canUsePrivateApi && !!viewerId : true);

  useEffect(() => {
    if (!postId || !viewerReady || !sortLoaded) return;
    // A boost's replies are its original's; a cached boost names it.
    const boosted = usePostsStore.getState().getPostFromDb(postId)?.boost?.originalPost?.id;
    const target = boosted ? String(boosted) : postId;
    prefetchFeed({
      type: 'replies' as FeedType,
      filters: {
        postId: target,
        parentPostId: target,
        sort: SORT_TO_API[sortOrder],
        includeNestedReplies: treeView,
      },
      viewerId,
    });
  }, [postId, viewerReady, sortLoaded, sortOrder, treeView, viewerId]);
}

/**
 * A post and its thread, in the Bloom language: the thread is the screen's
 * content; its title, Back, thread preferences and the reply prompt floating
 * over the thread are the screen's chrome (Bloom's PageHeader; on iOS, in the
 * app's stack, the system navigation bar).
 */
const PostDetailScreen = screen(function PostDetailScreen({
  postId: id,
  onBack,
}: PostDetailScreenProps) {
  const openPostEngagement = useOpenPostEngagement();
  // The post draws first; its replies and the reply prompt mount once the push
  // transition has ended (and, where nothing slides it in, a frame later), so
  // the slide starts at once and runs without them on its frames.
  const entered = useScreenEntered();
  const afterFirstFrame = useAfterFirstFrame();
  const restReady = entered && afterFirstFrame;
  // The reply prompt (with the tabs docked beside it) replaces the app's bar.
  // The bar steps aside from the post's first frame, before the prompt mounts,
  // in Bloom on the UI thread: the shell does not re-render for a post.
  const ownsNavigation = usePostOwnsNavigation();
  // Supervision, the post and its replies load at the same time; only what is
  // SHOWN waits for the access gate (see the returns below).
  const access = usePostReadAccess(id ? String(id) : '');
  const requiresFreshReads = access.supervised;
  usePrefetchReplies(id ? String(id) : '');
  const router = useRouter();
  const back = useScreenBack();
  const getPostById = usePostsStore((state) => state.getPostById);
  const revalidatePostById = usePostsStore((state) => state.revalidatePostById);
  const { user } = useAuth();
  const viewerId = user?.id;
  const theme = useTheme();
  const { t } = useTranslation();
  const { treeView, sortOrder } = useThreadPreferences();

  // The cached post for this id, read reactively from the shared cache (re-reads
  // whenever the cache mutates: background revalidation, optimistic like/boost,
  // etc. — compiler-safe `useSyncExternalStore` under the hood). Seeded by the
  // feed when the post was already visible, so the detail screen paints
  // instantly instead of issuing a cold blocking fetch on open.
  const cachedPost: PostDetailEntity | null = usePostSelector(id ? String(id) : undefined);

  // `post` holds either the cached post (instant) or a network-fetched post
  // (cache miss). When the cache has the post, it is the source of truth and
  // stays in sync via `cachedPost`; on a cache miss we fall back to the fetched
  // value held in `fetchedPost`.
  const [fetchedPost, setFetchedPost] = useState<PostDetailEntity | null>(null);
  const post = cachedPost ?? fetchedPost;
  const commerceOpenRecorded = useRef<string | null>(null);
  const hasCommerce = Boolean(post?.content?.attachments?.some((item) => item.type === 'commerce'));
  useEffect(() => {
    if (!id || !hasCommerce || commerceOpenRecorded.current === String(id)) return;
    commerceOpenRecorded.current = String(id);
    void commerceService.recordMetric('posts', String(id), 'open').catch(() => {});
  }, [id, hasCommerce]);

  // The full ancestor chain above the focused post, ordered ROOT FIRST … the
  // immediate parent LAST. Rendered as one connected thread above the focused
  // post (Bluesky-style). Empty for a root post (no parent).
  const [ancestors, setAncestors] = useState<PostDetailEntity[]>(() =>
    requiresFreshReads
      ? []
      : (getCachedAncestorChain(
          id ? String(id) : '',
          cachedPost?.parentPostId,
        ) as PostDetailEntity[]),
  );
  // The author's self-thread continuation spine BELOW the focused post, ordered
  // root-first (c1 … cN). Populated only when the focused post is a self-thread
  // root (the backend returns [] otherwise), so a non-thread post is unchanged.
  // Its own connected group, below the focused post and its metadata.
  const [continuations, setContinuations] = useState<PostDetailEntity[]>([]);
  const [threadPositions, setThreadPositions] = useState<
    ReadonlyMap<string, { index: number; total: number }>
  >(new Map());
  const [collapsedThreadId, setCollapsedThreadId] = useState<string | null>(null);
  const continuationsExpanded = collapsedThreadId !== id;
  // Only block first paint when there is no cached post to render. A cache hit
  // paints immediately and revalidates in the background (stale-while-revalidate).
  const [loading, setLoading] = useState(() => !cachedPost);
  const [error, setError] = useState<string | null>(null);
  const [repliesReloadKey] = useState(0);

  // The TAIL of the OP's self-thread — the last continuation (cN). Undefined for
  // a non-thread post (no continuation spine).
  const threadTailId =
    continuations.length > 0 ? String(continuations[continuations.length - 1].id) : undefined;

  // A boost (`type:'boost'`) is its OWN post with an empty body whose content is
  // the original it boosted — so `/p/<boostId>` renders as the booster's post
  // with the original embedded as a nested sub-card (the same way the feed row
  // renders a boost). A boost has no replies of its own; replies attach to the
  // original, so both reply targets below resolve to the original's id.
  const boostOriginalId = post?.boost?.originalPost?.id
    ? String(post.boost.originalPost.id)
    : undefined;

  // Target that drives the REPLIES FEED query: the focused post itself (the
  // self-thread ROOT when this is a thread). The backend expands a self-thread
  // root into its whole continuation spine and returns external replies to ANY
  // spine node (root … cN), EXCLUDING the OP's own continuations — so this must be
  // the root, NOT the tail. For a non-thread post the root IS the focused post.
  const repliesQueryTargetId = boostOriginalId ?? String(id);

  // Target a NEW reply attaches to: the thread TAIL (cN) when this is a self-thread
  // (Bluesky — reply to the latest thread post), else the focused post. Because the
  // spine-aware replies feed includes the tail's children, a reply composed here
  // surfaces in the replies list.
  const composeReplyTargetId = boostOriginalId ?? threadTailId ?? String(id);

  // Memoize filters for replies feed
  const feedFilters = useMemo(
    () => ({
      postId: repliesQueryTargetId,
      parentPostId: repliesQueryTargetId,
      sort: SORT_TO_API[sortOrder],
      includeNestedReplies: treeView,
    }),
    [repliesQueryTargetId, sortOrder, treeView],
  );

  const feedContentStyle = useMemo(() => ({ paddingBottom: FEED_BOTTOM_PADDING }), []);

  const openReplyPreferences = useCallback(() => {
    void presentSheet(() => <ReplyPreferencesSheet />);
  }, []);

  const handleOpenReply = useCallback(() => {
    // A new reply attaches to the thread tail (or the focused post / boost
    // original), never to the boost record itself.
    if (composeReplyTargetId) router.push(`/compose?replyToPostId=${composeReplyTargetId}`);
  }, [composeReplyTargetId, router.push]);

  // Watch this post's engagement counters for as long as it is on screen.
  //
  // This is the one surface where a stale count is conspicuous: the reader is
  // looking at a single post, often for minutes, and someone else's like or
  // reply lands under their eyes. Feeds deliberately do NOT subscribe — a
  // screenful of posts would be a room each, and a number a few seconds old in
  // a scrolling list is not the same problem.
  //
  // A genuine external subscription, hence an effect. The server re-checks
  // that this viewer may read the post before admitting the socket, so the id
  // in the URL grants nothing on its own; like everything the reader sees, it
  // waits for the access gate.
  const accessAllowed = access.allowed;
  useEffect(() => {
    const postId = String(id ?? '');
    if (!postId || !viewerId || !accessAllowed) return;

    socketService.joinPost(postId);
    return () => socketService.leavePost(postId);
  }, [id, viewerId, accessAllowed]);

  // Track the view once the reader is shown the post. The ack carries the
  // post's fresh total — the server reads it back specifically to return it —
  // so it goes into the shared cache rather than being dropped: this screen
  // renders that number, and the view it just recorded is precisely the one it
  // would otherwise be missing.
  useEffect(() => {
    const postId = String(id ?? '');
    if (!postId || !viewerId || !accessAllowed) return;
    insightsService
      .trackPostView(postId)
      .then((ack) => applyServerViewCounts({ [postId]: ack.viewsCount }))
      .catch((error) => {
        // View tracking is best-effort and must never reach the reader, but a
        // count that silently stops updating should still be diagnosable.
        postDetailLogger.debug('Post view tracking failed', { error });
      });
  }, [id, viewerId, accessAllowed]);

  // Load the post. When the feed already cached it, the post is rendered
  // synchronously above (`cachedPost`) and this effect only revalidates it in
  // the background (stale-while-revalidate) — no spinner, no blocking fetch.
  // On a true cache miss it does a single blocking fetch.
  useEffect(() => {
    if (!id) {
      setError('Post ID is required');
      setLoading(false);
      return;
    }

    let cancelled = false;
    const postId = String(id);

    // Drop any ancestor chain belonging to a previously-viewed post so the new
    // focused post never momentarily renders under stale parents on navigation.
    // Reset to THIS post's cached prefix rather than to nothing: on mount the
    // state initializer already put it there, and resetting to `[]` here would
    // blank it for a frame before the async walk put the same rows back.
    // Each reset keeps the state it already holds when nothing changed, so
    // opening a post does not re-render it three times while it slides in.
    setAncestors((current) =>
      sameEntities(
        current,
        requiresFreshReads
          ? []
          : (getCachedAncestorChain(
              postId,
              usePostsStore.getState().getPostFromDb(postId)?.parentPostId,
            ) as PostDetailEntity[]),
      ),
    );
    // Likewise drop the previous post's continuation spine and numbering.
    setContinuations((current) => (current.length === 0 ? current : []));
    setThreadPositions((current) => (current.size === 0 ? current : new Map()));

    // Read the complete author spine even when opening one of its continuations,
    // so "2/3" does not become "1/2" when the focused post changes. Only the root
    // renders the continuation group; reply targets and ancestor loading stay the same.
    const loadContinuations = (target: PostDetailEntity | null | undefined) => {
      if (!target?.metadata?.isThread) return;
      const rootId = target.context?.parentThreadId ?? postId;
      feedService
        .getThreadContinuations(rootId)
        .then((spine) => {
          if (cancelled) return;
          setContinuations(rootId === postId ? spine : []);
          // A missing/hidden part means the visible list cannot establish a
          // trustworthy position. Omit numbering instead of inventing a total.
          const ids = [rootId, ...spine.map((part) => String(part.id))];
          if (spine.length > 0 && spine.every((part, index) => part.parentPostId === ids[index])) {
            setThreadPositions(
              new Map(
                ids.map((partId, index) => [partId, { index: index + 1, total: ids.length }]),
              ),
            );
          }
        })
        .catch(() => {
          if (!cancelled) {
            setContinuations([]);
            setThreadPositions(new Map());
          }
        });
    };

    // The reply chain above the focused post, root first. The cached prefix is
    // already on screen (initial state above); `loadPostAncestors` answers the
    // rest in at most one request, and none when the cache reaches the root. An
    // ancestor the viewer may not read ends the chain (render what loaded).
    // Boosts have no `parentPostId`, so they yield an empty chain — the boost
    // renders standalone with its original embedded (reply targets resolve to
    // the original via `boostOriginalId`, unchanged).
    const loadAncestors = async (startParentId: string | null | undefined) => {
      const chain = await usePostsStore
        .getState()
        .loadPostAncestors(postId, startParentId, { fresh: requiresFreshReads });
      if (!cancelled) setAncestors((current) => sameEntities(current, chain as PostDetailEntity[]));
    };

    const run = async () => {
      setError(null);

      // A post not held in memory may be on disk from an earlier session: read
      // it now, when the screen opens, and paint it while it is read again.
      await Post.load([postId]);
      if (cancelled) return;
      const hadCache = !!usePostsStore.getState().getPostFromDb(postId);
      if (hadCache) {
        // Instant paint already happened from `cachedPost`. Revalidate in
        // the background so engagement/viewer state is fresh; the reactive
        // store read (`cachedPost`) picks up the refreshed post.
        const cached = usePostsStore.getState().getPostFromDb(postId);
        loadContinuations(cached);
        loadAncestors(cached?.parentPostId);
        // The supervised entry gate has already read this post with current authority.
        if (requiresFreshReads) return;
        revalidatePostById(postId).then((fresh) => {
          if (cancelled) return;
          if (!fresh && !usePostsStore.getState().getPostFromDb(postId)) {
            setFetchedPost(null);
            setAncestors([]);
            setContinuations([]);
            setError(t('safety.contentUnavailable'));
            return;
          }
          // A post is never re-parented, so the revalidated copy almost
          // always names the parent the walk above already started from —
          // and re-walking it re-issues a fetch for every uncached hop for
          // an identical chain. The one case worth the second walk is a
          // cached copy that was PARTIAL and carried no `parentPostId`
          // (the shared cache holds degraded rows; see `isRenderableBoost`
          // in `postsStore`), which is why this compares rather than
          // deleting the branch outright.
          if (cancelled || !fresh?.parentPostId) return;
          if (fresh.parentPostId === cached?.parentPostId) return;
          loadAncestors(fresh.parentPostId);
        });
        return;
      }

      // Cache miss — first consult the Android widget's account-scoped,
      // persistent copy. A cold app launched from a card has no JS/SQLite
      // feed cache yet, but the widget necessarily has this exact hydrated
      // post already; painting it before revalidation avoids a redundant
      // blocking round trip on the tap path.
      try {
        setLoading(true);
        const widgetJson = await getFollowingCachedPost(postId);
        if (cancelled) return;
        if (widgetJson) {
          try {
            const widgetPost = JSON.parse(widgetJson) as HydratedPost;
            if (String(widgetPost.id) === postId) {
              usePostsStore.getState().cachePosts([widgetPost]);
              setFetchedPost(widgetPost);
              setLoading(false);
              loadContinuations(widgetPost);
              loadAncestors(widgetPost.parentPostId);
              void revalidatePostById(postId).then((fresh) => {
                if (cancelled) return;
                if (!fresh && !usePostsStore.getState().getPostFromDb(postId)) {
                  setFetchedPost(null);
                  setAncestors([]);
                  setContinuations([]);
                  setError(t('safety.contentUnavailable'));
                }
              });
              return;
            }
          } catch (error) {
            postDetailLogger.debug('Ignoring unreadable widget post cache', { error });
          }
        }

        // True cache miss: perform the normal blocking fetch.
        const response = await getPostById(postId);
        if (cancelled) return;
        setFetchedPost(response);
        loadContinuations(response);
        loadAncestors(response?.parentPostId);
      } catch {
        if (!cancelled) setError('Failed to load post');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();

    return () => {
      cancelled = true;
    };
  }, [id, getPostById, revalidatePostById, requiresFreshReads, t]);

  const handleBack = () => {
    if (onBack) onBack();
    else back?.();
  };

  // Server discovery policy includes author privacy, boost origins and remote
  // safety flags absent from this DTO. Never infer indexing from visibility alone.
  const [initialSEO] = useState(() =>
    Platform.OS === 'web' && typeof document !== 'undefined'
      ? readServerSEO(document, window.location.pathname)
      : undefined,
  );
  const postUrl = `${WEB_BASE_URL}/p/${encodeURIComponent(String(id))}`;
  const locallyRestricted = Boolean(
    post &&
      (('visibility' in post && post.visibility !== 'public') ||
        ('status' in post && post.status && post.status !== 'published') ||
        ('visibility' in post.metadata && post.metadata.visibility !== 'public') ||
        ('status' in post.metadata &&
          post.metadata.status &&
          post.metadata.status !== 'published') ||
        post.metadata?.isSensitive ||
        post.metadata?.spoilerText),
  );
  const authoritativeSEO =
    initialSEO?.url === postUrl && !locallyRestricted ? initialSEO : undefined;
  const postAuthor = post?.user?.name?.displayName || t('common.someone');
  const postTitle =
    authoritativeSEO?.title ||
    t('seo.post.title', { author: postAuthor, defaultValue: `${postAuthor} on Mention` });
  const postDescription =
    authoritativeSEO?.description ||
    t('seo.post.description', { defaultValue: 'View this post on Mention' });
  const postImage = authoritativeSEO?.image;

  // List header for Feed: ancestor thread + focused post + the OP's self-thread
  // spine. The reply composer is NOT part of it — it is pinned to the bottom of
  // the Screen footer slot below.
  const listHeader = useMemo(() => {
    if (!post) return null;
    const hasAncestors = ancestors.length > 0;
    const hasContinuations = continuations.length > 0;
    return toElement(
      VStack(
        /* A private mention says who can see it before anything else in the
                thread; replies here stay inside the conversation (server-enforced). */ isPrivateMention(
          post,
        )
          ? VStack(
              LAdmonition(
                LText(
                  t('privateMentions.onlyMentioned', {
                    defaultValue: 'Only visible to the people mentioned',
                  }),
                ),
              ).style('info'),
            )
              .padding('horizontal', 'lg')
              .padding('top', 'md')
              .padding('bottom', 'xs')
              .testID('private-mention-hint')
          : null,
        /* Ancestor chain rendered top-to-bottom (root first) as ONE
                        connected thread. Each ancestor draws the thread line DOWN from
                        its avatar (`isThreadParent`) and, for every hop below the root,
                        receives the incoming line from above (`isThreadChild`), so the
                        line is continuous root → … → immediate parent. `attachedBelow`
                        drops each ancestor's bottom border/padding so they connect flush
                        with no separators between them or into the focused post. */ LEmbed(
          ancestors.map((ancestor, index) => (
            <PostItem
              openPostEngagement={openPostEngagement}
              key={String(ancestor.id ?? index)}
              post={ancestor}
              threadPosition={threadPositions.get(String(ancestor.id))}
              isThreadParent
              isThreadChild={index > 0}
              attachedBelow
              onReply={handleOpenReply}
            />
          )),
        ),
        /* Ancestors end at the focused avatar; no rail crosses its full-width body. */ LEmbed(
          <PostItem
            openPostEngagement={openPostEngagement}
            post={post}
            threadPosition={threadPositions.get(String(post.id))}
            isPostDetail
            isThreadChild={hasAncestors}
            isThreadLastChild={hasAncestors}
            onReply={handleOpenReply}
          />,
        ),
        LEmbed(
          hasContinuations && (
            <Accordion
              value={continuationsExpanded ? 'continuations' : undefined}
              onValueChange={(value) => setCollapsedThreadId(value ? null : id)}
            >
              <AccordionItem value="continuations" style={continuationStyles.item}>
                <AccordionTrigger
                  style={continuationStyles.trigger}
                  textStyle={continuationStyles.triggerText}
                >
                  {t('post.threadContinuation', {
                    defaultValue: 'Thread continuation ({{count}})',
                    count: continuations.length,
                  })}
                </AccordionTrigger>
                <AccordionContent contentStyle={continuationStyles.content}>
                  {continuations.map((continuation, index) => {
                    const isLast = index === continuations.length - 1;
                    return (
                      <PostItem
                        openPostEngagement={openPostEngagement}
                        key={String(continuation.id)}
                        post={continuation}
                        threadPosition={threadPositions.get(String(continuation.id))}
                        isThreadChild={index > 0}
                        isThreadParent={!isLast}
                        isThreadLastChild={isLast}
                        attachedBelow={!isLast}
                        onReply={handleOpenReply}
                      />
                    );
                  })}
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          ),
        ),
      ),
    );
  }, [
    post,
    ancestors,
    continuations,
    threadPositions,
    continuationsExpanded,
    id,
    t,
    handleOpenReply,
    openPostEngagement,
  ]);

  // Under the island build, the focused post and the thread above it go to the island's header
  // slot, in place of `listHeader` (React Native's rows).
  const islandDetail = useMemo(
    () =>
      ISLAND_FEED && post
        ? { post: post as HydratedPost, ancestors: ancestors as HydratedPost[] }
        : undefined,
    [post, ancestors],
  );

  /** The screen's chrome around one of its bodies. */
  const chrome = (content: ReactNode) => {
    const screenNode = Embed(content)
      .title(
        post && 'metadata' in post && post.metadata?.isThread ? 'Thread' : t('screens.post.title'),
      )
      .headingLevel(2)
      .onBack(handleBack)
      .backLabel(t('common.back', { defaultValue: 'Back' }))
      .replacesBottomBar(ownsNavigation)
      .toolbar(
        post
          ? LanguageButton(Icon(RiEqualizerLine))
              .style('subtle')
              .tint('neutral')
              .shape('circle')
              .label(t('settings.threadPreferences.title', { defaultValue: 'Thread preferences' }))
              .onPress(openReplyPreferences)
          : null,
      );
    // The reply prompt floats over the thread, which scrolls under it.
    return replyFooter
      ? screenNode.footer(Embed(replyFooter), { placement: 'overlay', keyboard: 'follow' })
      : screenNode;
  };
  const replyFooter =
    user && restReady ? (
      <PostReplyFooter>
        {post && access.allowed && postAcceptsReplies(post) ? (
          <CompactReplyComposer
            key={`${user.id}:${composeReplyTargetId}`}
            postId={composeReplyTargetId}
            placeholder={
              isPrivateMention(post)
                ? t('privateMentions.replyPlaceholder', { defaultValue: 'Reply privately' })
                : t('compose.replyPlaceholder', { defaultValue: 'Post your reply' })
            }
          />
        ) : undefined}
      </PostReplyFooter>
    ) : undefined;
  if (access.failed) {
    return chrome(
      <EmptyState
        error={{
          title: t('safety.contentUnavailable'),
          message: t('safety.retryDescription'),
          onRetry: access.retry,
        }}
      />,
    );
  }
  if (!access.allowed) return chrome(<FeedSkeleton />);
  if (!loading && (error || !post)) {
    return chrome(
      <>
        <SEO
          title={t('seo.post.notFound')}
          description={t('seo.post.notFoundDescription')}
          robots="noindex,nofollow"
        />
        {toElement(
          VStack(
            LIcon(RiAlertLine).size('3xl').foreground('error'),
            RawText('Post Not Found')
              .font('xl')
              .leading('28px')
              .weight('semibold')
              .margin('top', 'lg')
              .margin('bottom', 'sm')
              .foreground('foreground'),
            RawText(error || "The post you're looking for doesn't exist or has been deleted.")
              .font('16')
              .textAlign('center')
              .leading('22px')
              .margin('bottom', '2xl')
              .foreground('muted'),
            LButton(LText('Go Back')).size('lg').onPress(handleBack),
          )
            .padding('horizontal', '3xl')
            .flex('1')
            .align('center')
            .justify('center'),
        )}
      </>,
    );
  }
  return chrome(
    <>
      <SEO
        title={postTitle}
        description={postDescription}
        image={postImage}
        type="article"
        ready={Boolean(post)}
        robots={authoritativeSEO?.robots || 'noindex,nofollow'}
        jsonLd={authoritativeSEO?.jsonLd}
        author={postAuthor}
        publishedTime={post && 'metadata' in post ? post.metadata?.createdAt : undefined}
        modifiedTime={post && 'metadata' in post ? post.metadata?.updatedAt : undefined}
      />
      {loading && !post ? (
        <FeedSkeleton />
      ) : (
        <Feed
          type={'replies' as FeedType}
          filters={feedFilters}
          reloadKey={repliesReloadKey}
          listHeaderComponent={islandDetail ? undefined : listHeader}
          islandDetail={islandDetail}
          hideHeader
          threaded={treeView}
          threadPostId={repliesQueryTargetId}
          contentContainerStyle={feedContentStyle}
          rowsDeferred={!restReady}
        />
      )}
    </>,
  ).testID('post-screen');
});

export default PostDetailScreen;

// The thread's continuation section: no rule of its own, the post's side
// padding on its trigger, and its posts edge to edge. The accordion node takes
// no style for its item, trigger or body, so the section keeps Bloom's JSX.
const continuationStyles = StyleSheet.create({
  item: { borderWidth: 0 },
  trigger: { paddingHorizontal: 12, paddingVertical: 12 },
  triggerText: { fontSize: 13 },
  content: { padding: 0 },
});
