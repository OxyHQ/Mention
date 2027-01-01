import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { HydratedStory, StoryHighlightResponse } from '@mention/shared-types/story';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { StoryViewer } from '@oxy.so/bloom/chat-people';
import { Dialog } from '@oxy.so/bloom/dialog';
import { HeaderDockProvider } from '@oxy.so/bloom/layout';
import { useAppForeground } from '@oxy.so/bloom/hooks';
import { formatRelativeTime, useBloomLocale } from '@oxy.so/bloom/locale';
import { useRouter } from '@/lib/navigation/router';
import { openExternalLink } from '@/utils/openExternalLink';
import { useCanPost } from '@/hooks/useCanPost';
import { ownStoryActions } from './highlightActions';
import { storyContent, storyName, type StoryCursor, type storyPosition } from './tray';
import { StoryLayers, StoryMedia } from './StoryMedia';

interface StoryDialogProps {
  position: NonNullable<ReturnType<typeof storyPosition>>;
  select: (value: StoryCursor | null) => void;
  onSeen?: (item: HydratedStory) => void;
  highlight?: StoryHighlightResponse;
}

export default function StoryDialog(props: StoryDialogProps) {
  const { t } = useTranslation();
  const { width, height } = useWindowDimensions();
  const [muted, setMuted] = useState(true);
  const client = useQueryClient();
  const { user, canUsePrivateApi } = useAuth();
  const canPost = useCanPost();
  const [menu, setMenu] = useState(false);
  const opening = useRef(false);
  const { group, item } = props.position;
  const owner = props.highlight?.user.id ?? group.user.id;
  const more =
    group.isOwn && user?.id === owner && canPost && canUsePrivateApi
      ? async () => {
          if (opening.current) return;
          opening.current = true;
          setMenu(true);
          try {
            await ownStoryActions(owner, item, client, props.highlight, () => props.select(null));
          } finally {
            opening.current = false;
            setMenu(false);
          }
        }
      : undefined;
  const { previous, next } = props.position;
  const { select } = props;
  useEffect(() => {
    if (Platform.OS !== 'web' || menu) return;
    // Changing stories remounts the page, including the focused navigation
    // button. Keep arrow navigation on the lifetime of the dialog instead.
    function move(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ArrowRight') select(next);
      else if (event.key === 'ArrowLeft' && previous) select(previous);
      else return;
      event.preventDefault();
      event.stopPropagation();
    }
    window.addEventListener('keydown', move, true);
    return () => window.removeEventListener('keydown', move, true);
  }, [previous, next, select, menu]);
  const stageWidth = Math.max(1, Math.min(480, width - 32, Math.floor(((height - 48) * 9) / 16)));
  return (
    <Dialog
      open
      placement="center"
      material="flat"
      contentPadding={0}
      scrollable={false}
      backdrop={{ dimOpacity: 0.65, blurIntensity: 0 }}
      maxWidth={stageWidth}
      maxHeightRatio={1}
      label={t('stories.viewer')}
      onClose={() => props.select(null)}
      testID="story-dialog"
    >
      {/* The viewer's PageHeader belongs to the dialog. It must not inherit
          the Home tabs' scroll target or change their measured clearance. */}
      <HeaderDockProvider>
        <StoryPage
          key={`${group.user.id}:${item.id}`}
          {...props}
          muted={muted}
          onMute={setMuted}
          menu={menu}
          onMore={more}
        />
      </HeaderDockProvider>
    </Dialog>
  );
}

function StoryPage({
  position: { group, index, item, previous, next },
  select,
  onSeen,
  muted,
  onMute,
  menu,
  onMore,
}: StoryDialogProps & {
  muted: boolean;
  onMute: (value: boolean) => void;
  menu: boolean;
  onMore?: () => void;
}) {
  const { t } = useTranslation();
  const locale = useBloomLocale();
  const router = useRouter();
  const foreground = useAppForeground();
  const [paused, setPaused] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const content = storyContent(item);
  const video = content.kind === 'video' && !failed;
  const ready = useCallback(() => setLoaded(true), []);
  const fail = useCallback(() => setFailed(true), []);
  const canShow = content.kind === 'text' || loaded;
  const waiting = !canShow && !failed && (content.kind === 'image' || video);
  useEffect(() => {
    if (foreground && canShow && !failed) onSeen?.(item);
  }, [foreground, canShow, failed, item, onSeen]);

  const media = (
    <StoryMedia
      item={item}
      separateLayers
      paused={paused || !foreground || menu}
      muted={muted}
      failed={failed}
      onReady={ready}
      onError={fail}
      onProgress={setProgress}
      onEnd={() => {
        if (!menu) select(next);
      }}
    />
  );
  return (
    <View style={{ width: '100%', aspectRatio: 9 / 16 }}>
      <StoryViewer
        testID="story-viewer"
        name={storyName(group)}
        avatar={group.user.avatar ?? undefined}
        time={formatRelativeTime(new Date(item.createdAt), locale, { style: 'short' })}
        stories={group.items.map((entry) => ({
          id: entry.id,
          duration: entry.duration ? entry.duration * 1000 : undefined,
          media: entry.id === item.id ? media : undefined,
        }))}
        index={index}
        onNext={() => select(next)}
        onPrevious={previous ? () => select(previous) : undefined}
        onClose={() => select(null)}
        paused={paused || !foreground || waiting || menu}
        onMore={onMore}
        progress={video ? progress : undefined}
        muted={muted}
        onMutedChange={video ? onMute : undefined}
        composer={
          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'center' }}>
            {item.sharedPost?.available &&
              content.kind !== 'hidden' &&
              content.kind !== 'unavailable' && (
                <Button
                  tone="neutral"
                  onPress={() => {
                    select(null);
                    router.push(`/p/${item.sharedPost?.id}`);
                  }}
                >
                  {t('stories.viewPost')}
                </Button>
              )}
            <Button
              testID="story-pause"
              tone="neutral"
              onPress={() => setPaused((value) => !value)}
            >
              {paused ? t('videos.play') : t('videos.pause')}
            </Button>
          </View>
        }
      />
      {canShow && !failed && content.kind !== 'hidden' && content.kind !== 'unavailable' && (
        <StoryLayers
          layers={item.overlays}
          open={(target) => {
            if (menu) return;
            select(null);
            if ('href' in target) router.push(target.href);
            else void openExternalLink(target.url);
          }}
        />
      )}
    </View>
  );
}
