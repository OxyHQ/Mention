import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Text, type TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type {
  HydratedStory,
  StoryHighlightResponse,
  StoryLayerState,
} from '@mention/shared-types/story';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { StoryPresentation, StoryViewer } from '@oxy.so/bloom/chat-people';
import { useAppForeground } from '@oxy.so/bloom/hooks';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { useIsFocused, useRouter } from '@/lib/navigation/router';
import { openExternalLink } from '@/utils/openExternalLink';
import { useCanPost } from '@/hooks/useCanPost';
import { updateStoryItem } from './storyActionService';
import type { StoryLink } from './storyLink';
import {
  storyContent,
  storyName,
  type StoryCursor,
  type StoryNeighbor,
  type storyPosition,
} from './tray';
import { StoryLayers, StoryMedia, StoryStill } from './StoryMedia';
import { useStoryActions } from './useStoryActions';
import { storySong, useStorySound } from './useStorySound';

interface StoryDialogProps {
  position: NonNullable<ReturnType<typeof storyPosition>>;
  select: (value: StoryCursor | null) => void;
  onSeen?: (item: HydratedStory) => void;
  highlight?: StoryHighlightResponse;
  previousGroup?: StoryNeighbor;
  nextGroup?: StoryNeighbor;
  archive?: boolean;
}

export default function StoryDialog(props: StoryDialogProps) {
  const { t } = useTranslation();
  const [muted, setMuted] = useState(true);
  const focused = useIsFocused();
  const foreground = useAppForeground() && focused;
  const [reader] = useState(currentAccountId);
  const [retired, setRetired] = useState(false);
  const { user, canUsePrivateApi } = useAuth();
  const canPost = useCanPost();
  const { group, item } = props.position;
  const owner = props.highlight?.user.id ?? group.user.id;
  const { select } = props;
  useEffect(() => {
    // Account changes can be batched. Even A → B → A retires A's old draft.
    function checkReader() {
      if (currentAccountId() !== reader) {
        setRetired(true);
        select(null);
      }
    }
    const unsubscribe = subscribeAccount(checkReader);
    checkReader();
    return unsubscribe;
  }, [reader, select]);
  if (retired || currentAccountId() !== reader) return null;
  const viewer =
    canUsePrivateApi &&
    reader &&
    reader === user?.id &&
    owner &&
    group.isOwn === (owner === reader) &&
    (!props.highlight || props.highlight.isOwn === group.isOwn)
      ? reader
      : undefined;

  const { previousGroup, nextGroup } = props;
  return (
    <StoryPresentation
      groupId={group.user.id}
      label={t('stories.viewer')}
      testID="story-dialog"
      previous={previousGroup && <StoryStill item={previousGroup.item} />}
      next={nextGroup && <StoryStill item={nextGroup.item} />}
      onClose={() => select(null)}
      onTurn={(direction) => {
        const target = direction === 1 ? nextGroup : previousGroup;
        if (target) select(target.cursor);
      }}
    >
      {({ paused, turn, close }) => (
        <StoryPage
          key={`${viewer}:${canPost}:${group.user.id}:${item.id}`}
          {...props}
          owner={owner}
          viewer={viewer}
          foreground={foreground}
          canPost={canPost}
          muted={muted}
          onMute={setMuted}
          transferring={paused}
          move={(target) => {
            if (!target) close();
            else if (target.author === nextGroup?.cursor.author) turn(1);
            else if (target.author === previousGroup?.cursor.author) turn(-1);
            else select(target);
          }}
        />
      )}
    </StoryPresentation>
  );
}

function StoryPage({
  position: { group, index, item, previous, next },
  foreground,
  select,
  move,
  transferring,
  onSeen,
  muted,
  onMute,
  owner,
  viewer,
  canPost,
  highlight,
  archive,
}: StoryDialogProps & {
  move: StoryDialogProps['select'];
  transferring: boolean;
  foreground: boolean;
  muted: boolean;
  onMute: (value: boolean) => void;
  owner: string;
  viewer?: string;
  canPost: boolean;
}) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const router = useRouter();
  const client = useQueryClient();
  const replyInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [paused, setPaused] = useState(false);
  const [stickerHold, setStickerHold] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const {
    compose,
    pending,
    menu,
    paused: editing,
    controls,
    unsent,
  } = useStoryActions({
    viewer,
    owner,
    item,
    canPost,
    archive,
    highlight,
    close: () => select(null),
    onProfile: (href) => {
      select(null);
      router.push(href);
    },
  });
  const blocked = transferring || pending || stickerHold || overflowOpen || !foreground;
  const stopped = paused || blocked || editing;
  const content = storyContent(item);
  const video = content.kind === 'video' && !failed;
  const ready = useCallback(() => setLoaded(true), []);
  const fail = useCallback(() => setFailed(true), []);
  const canShow = content.kind === 'text' || loaded;
  const waiting = !canShow && !failed && (content.kind === 'image' || video);
  const song =
    !failed && content.kind !== 'unavailable' && content.kind !== 'hidden'
      ? storySong(item)
      : undefined;
  const sound = useStorySound({
    song: song?.previewUrl,
    video,
    active: !stopped && !waiting,
    muted,
    onMute,
  });
  useEffect(() => {
    if (viewer && foreground && canShow && !failed && !transferring) onSeen?.(item);
  }, [viewer, foreground, canShow, failed, item, onSeen, transferring]);

  useEffect(() => {
    if (Platform.OS !== 'web' || blocked || editing) return;
    // Page changes replace the focused navigation button. Keep shortcuts on
    // the window, but never steal a text caret or a sticker's slider keys.
    function navigate(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing
      )
        return;
      const target = event.target as Element | null;
      if (
        target?.closest?.(
          'input, textarea, select, [contenteditable], [role="textbox"], [role="slider"], [role="radio"], [role="checkbox"], [role="radiogroup"], [role="menu"], [role="listbox"], [role="tablist"]',
        )
      )
        return;
      if (event.key === 'ArrowRight') move(next);
      else if (event.key === 'ArrowLeft' && previous) move(previous);
      else if (
        event.key === ' ' &&
        !event.repeat &&
        !target?.closest?.('button, [role="button"], [role="link"], a')
      ) {
        setPaused((value) => !value);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', navigate, true);
    return () => window.removeEventListener('keydown', navigate, true);
  }, [previous, next, move, blocked, editing]);

  const open = (target: StoryLink) => {
    if (menu || !foreground || (viewer && currentAccountId() !== viewer)) return;
    select(null);
    if ('href' in target) router.push(target.href);
    else void openExternalLink(target.url);
  };
  const time = formatRelativeTime(new Date(item.createdAt), locale, { style: 'short' });
  const media = (
    <StoryMedia
      item={item}
      separateLayers
      open={open}
      viewer={viewer}
      disabled={blocked}
      paused={stopped}
      muted={sound.videoMuted}
      failed={failed}
      onReady={ready}
      onError={fail}
      onProgress={setProgress}
      onEnd={() => {
        if (!stopped) move(next);
      }}
    />
  );
  return (
    <StoryViewer
      testID="story-viewer"
      replyInputRef={replyInput}
      name={storyName(group)}
      avatar={group.user.avatar ?? undefined}
      time={song ? `${time} · ♫ ${song.artist} · ${song.title}` : time}
      stories={group.items.map((entry) => ({
        id: entry.id,
        duration: entry.duration ? entry.duration * 1000 : undefined,
        media: entry.id === item.id && item.kind !== 'post' ? media : undefined,
      }))}
      index={index}
      onNext={blocked ? undefined : () => move(next)}
      onPrevious={!blocked && previous ? () => move(previous) : undefined}
      onClose={() => move(null)}
      paused={stopped || waiting}
      onPauseChange={setPaused}
      onOverflowOpenChange={setOverflowOpen}
      progress={video ? progress : undefined}
      muted={muted}
      onMutedChange={sound.toggle}
      {...controls}
      labels={{
        like: t('stories.like'),
        unlike: t('stories.unlike'),
        viewers:
          controls.viewerCount === undefined
            ? undefined
            : t('stories.seenBy', { count: controls.viewerCount }),
        replyPlaceholder: t('privateMentions.replyPlaceholder'),
        pause: t('videos.pause'),
        resume: t('videos.play'),
      }}
      accessory={
        unsent ? (
          <View className="flex-row items-center gap-2">
            <Text accessibilityRole="alert" className="flex-1 text-white">
              {t('stories.actionFailed')}
            </Text>
            <Button tone="neutral" onPress={controls.onReplySend}>
              {t('common.retry')}
            </Button>
          </View>
        ) : undefined
      }
      overlay={
        <>
          {item.kind === 'post' && media}
          {(canShow ||
            (content.kind === 'hidden' &&
              item.overlays.some((layer) => layer.kind === 'reveal'))) &&
            !failed &&
            content.kind !== 'unavailable' && (
              <StoryLayers
                item={item}
                layers={item.overlays}
                owner={owner}
                viewer={viewer}
                open={open}
                disabled={menu || !foreground}
                onHold={setStickerHold}
                onReveal={
                  content.kind === 'hidden' && controls.onReplyChange && !blocked
                    ? () => {
                        if (viewer && viewer === currentAccountId()) replyInput.current?.focus();
                      }
                    : undefined
                }
                compose={compose}
                paused={stopped}
                onReact={controls.onReact}
                onStickerState={(id: string, state: StoryLayerState) => {
                  if (viewer)
                    updateStoryItem(client, viewer, owner, item.id, (story) => ({
                      ...story,
                      overlays: story.overlays.map((layer) =>
                        layer.id === id ? { ...layer, state } : layer,
                      ),
                    }));
                }}
              />
            )}
        </>
      }
    />
  );
}
