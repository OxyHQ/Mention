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
import { Loading } from '@oxy.so/bloom/loading';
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
            <HighlightCover image={entry.coverUrl} background={entry.coverBackground} />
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
  const index = highlights.findIndex(({ id }) => id === cursor.author);
  const visible = [highlights[index], highlights[index + 1], highlights[index - 1]].filter(
    (entry) => !!entry?.itemCount,
  );
  const results = useQueries({
    queries: visible.map(({ id }) => ({
      queryKey: viewerQueryKeys.storyHighlight(viewer, author, id),
      queryFn: ({ signal }: { signal: AbortSignal }) => readHighlight(viewer, author, id, signal),
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
    })),
  });
  const active = highlights[index]?.itemCount ? results[0] : undefined;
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
  if (failed) return null;
  if (!detail) return <Loading accessibilityLabel={t('stories.loading')} />;
  const position = highlightPosition(detail, cursor, highlights, index);
  if (!position) return null;
  return (
    <Suspense fallback={null}>
      <StoryDialog position={position} select={select} highlight={detail} />
    </Suspense>
  );
}

function highlightPosition(
  detail: StoryHighlightResponse,
  cursor: StoryCursor,
  all: HydratedStoryHighlight[],
  index: number,
) {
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
  const position = storyPosition([group], { author: highlight.id, item });
  if (!position) return null;
  const before = all
    .slice(0, index)
    .reverse()
    .find((entry) => entry.itemCount);
  const after = all.slice(index + 1).find((entry) => entry.itemCount);
  return {
    ...position,
    previous: position.previous ?? (before ? { author: before.id, item: 'last' } : null),
    next: position.next ?? (after ? { author: after.id, item: '' } : null),
  };
}
