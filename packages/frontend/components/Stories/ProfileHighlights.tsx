import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import {
  MAX_STORY_HIGHLIGHTS,
  type HydratedStoryHighlight,
  type StoryHighlightResponse,
  type StoryTrayUser,
} from '@mention/shared-types/story';
import { OxyAdd } from '@oxy.so/bloom/icons/OxyAdd';
import { ScrollArea } from '@oxy.so/bloom/layout';
import { StoryCollection } from '@oxy.so/bloom/chat-indicators';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { useTheme } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { useCanPost } from '@/hooks/useCanPost';
import { useSupervisionState } from '@/hooks/useSupervisionState';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { HighlightCover } from './HighlightCover';
import { openHighlightSheet } from './openHighlightSheet';
import { readHighlight, useStoryHighlights, useStoryReader } from './highlightService';
import { storyPosition, type StoryCursor } from './tray';

const StoryDialog = lazy(() => import('./StoryDialog'));

interface ProfileProps {
  viewer: string;
  author: string;
  expected: number;
  hasStories: boolean;
}

export default function ProfileHighlights(props: ProfileProps) {
  const reader = useStoryReader();
  const active = useScreenVisible();
  const supervision = useSupervisionState();
  if (!active || reader !== props.viewer || !supervision.ready || supervision.supervised)
    return null;
  return <Highlights {...props} />;
}

function Highlights({ viewer, author, expected, hasStories }: ProfileProps) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const canPost = useCanPost();
  const own = viewer === author;
  const { data, isPending } = useStoryHighlights(viewer, author);
  // Reuse a warm tray without starting a request or retaining it off Home.
  const client = useQueryClient();
  const madeStory =
    hasStories ||
    (own &&
      client
        .getQueryData<StoryTrayUser[]>(viewerQueryKeys.storyTray(viewer))
        ?.some((group) => group.isOwn && group.user.id === viewer && group.items.length));
  const canMake = own && canPost && madeStory && (data?.length ?? 0) < MAX_STORY_HIGHLIGHTS;
  const [cursor, select] = useState<StoryCursor | null>(null);
  const close = useCallback(() => select(null), []);
  const waiting = isPending && expected > 0;
  if (!canMake && !waiting && !data?.length) return null;
  return (
    <StoryCollection activeId={cursor?.author}>
      <View testID="profile-highlights">
        <ScrollArea
          horizontal
          scrollbar="never"
          accessibilityLabel={t('stories.highlights')}
          contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 12, gap: 6 }}
        >
          {canMake && (
            <Pressable
              className="w-20 items-center gap-1"
              accessibilityRole="button"
              accessibilityLabel={t('stories.highlightNewLabel')}
              onPress={() => void openHighlightSheet(viewer, { items: [] })}
            >
              <HighlightCover>
                <OxyAdd width={30} height={30} fill={colors.text} />
              </HighlightCover>
              <Text className="text-sm text-foreground" numberOfLines={1}>
                {t('stories.highlightNew')}
              </Text>
            </Pressable>
          )}
          {waiting ? (
            <Skeleton.Region label={t('stories.loading')} style={{ flexDirection: 'row', gap: 12 }}>
              {[1, 2, 3, 4, 5, 6].slice(0, expected).map((n) => (
                <Skeleton.Circle key={n} size={72} />
              ))}
            </Skeleton.Region>
          ) : null}
          {data?.map((entry) => (
            <Pressable
              key={entry.id}
              testID={`highlight-${entry.id}`}
              accessibilityRole="button"
              className="w-20 items-center gap-1"
              accessibilityLabel={t('stories.highlightLabel', { title: entry.title })}
              onPress={() => {
                if (own && canPost && !entry.itemCount) {
                  void openHighlightSheet(viewer, { highlight: entry, items: [] });
                } else select({ author: entry.id, item: '' });
              }}
            >
              <HighlightCover
                storyId={entry.id}
                image={entry.coverUrl}
                background={entry.coverBackground}
              />
              <Text className="text-sm text-foreground max-w-full" numberOfLines={1}>
                {entry.title}
              </Text>
            </Pressable>
          ))}
        </ScrollArea>
        {cursor && data && (
          <HighlightViewer
            viewer={viewer}
            author={author}
            highlights={data}
            cursor={cursor}
            select={select}
            close={close}
          />
        )}
      </View>
    </StoryCollection>
  );
}

/** The cursor's group id is the highlight, even when neighbouring highlights
 * repeat the same story. Only the open group and its neighbours retain media. */
function HighlightViewer({
  viewer,
  author,
  highlights,
  cursor,
  select,
  close,
}: {
  viewer: string;
  author: string;
  highlights: HydratedStoryHighlight[];
  cursor: StoryCursor;
  select: (next: StoryCursor | null) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const canPost = useCanPost();
  const [pending, setPending] = useState<StoryCursor | null>(null);
  const nonEmpty = highlights.filter((entry) => entry.itemCount > 0);
  const index = nonEmpty.findIndex(({ id }) => id === cursor.author);
  const previous = nonEmpty[index - 1];
  const next = index >= 0 ? nonEmpty[index + 1] : undefined;
  const visible = [nonEmpty[index], next, previous].filter((entry) => entry !== undefined);
  const results = useQueries({
    queries: visible.map(({ id }) => ({
      queryKey: viewerQueryKeys.storyHighlight(viewer, author, id),
      queryFn: ({ signal }: { signal: AbortSignal }) => readHighlight(viewer, author, id, signal),
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
    })),
  });
  const active = results[0];
  const ahead = next ? results[1] : undefined;
  const behind = previous ? results.at(-1) : undefined;
  // Keep the current presentation mounted while the neighboring highlight
  // is in flight. Its cover alone must never stand in for authorized data.
  function loading(id: string) {
    return results[visible.findIndex((entry) => entry.id === id)]?.isPending;
  }
  const waiting = pending && loading(pending.author);
  useEffect(() => {
    if (!pending || waiting) return;
    setPending(null);
    select(pending);
  }, [pending, waiting, select]);
  function move(to: StoryCursor | null) {
    if (to && to.author !== cursor.author && loading(to.author)) {
      setPending(to);
    } else select(to);
  }

  const detail = active?.data;
  const failed = !active || active.isError || !!(detail && !detail.items.length);
  const handled = useRef(false);
  useEffect(() => {
    if (!failed || handled.current) return;
    handled.current = true;
    close();
    if (detail?.isOwn && canPost)
      void openHighlightSheet(viewer, { highlight: detail.highlight, items: [] });
    else toast(t('stories.actionFailed'), { type: 'error' });
  }, [failed, close, detail, viewer, canPost, t]);
  if (failed || !detail) return null;
  const previousGroup = previous
    ? { cursor: { author: previous.id, item: 'last' }, item: behind?.data?.items.at(-1) }
    : undefined;
  const nextGroup = next
    ? { cursor: { author: next.id, item: '' }, item: ahead?.data?.items[0] }
    : undefined;
  const position = highlightPosition(detail, cursor);
  if (!position) return null;
  return (
    <Suspense fallback={null}>
      <StoryDialog
        position={{
          ...position,
          previous: position.previous ?? previousGroup?.cursor ?? null,
          next: position.next ?? nextGroup?.cursor ?? null,
        }}
        select={move}
        highlight={detail}
        previousGroup={previousGroup}
        nextGroup={nextGroup}
      />
    </Suspense>
  );
}

function highlightPosition(detail: StoryHighlightResponse, cursor: StoryCursor) {
  const { highlight, user, items, isOwn } = detail;
  const group: StoryTrayUser = {
    user: {
      ...user,
      id: highlight.id,
      name: { ...user.name, displayName: highlight.title },
      avatar: highlight.coverUrl,
    },
    items,
    isOwn,
    allSeen: true,
    closeFriends: false,
  };
  const item = cursor.item === 'last' ? items[items.length - 1].id : cursor.item || items[0].id;
  return storyPosition([group], { author: highlight.id, item });
}
