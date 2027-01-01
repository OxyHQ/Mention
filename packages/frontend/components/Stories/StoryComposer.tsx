import { useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { useQueryClient } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types/post';
import { MAX_STORY_TEXT_LENGTH, type CreateStoryResponse } from '@mention/shared-types/story';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { useAppForeground } from '@oxy.so/bloom/hooks';
import { OxyCamera } from '@oxy.so/bloom/icons/OxyCamera';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { OxyImage } from '@oxy.so/bloom/icons/OxyImage';
import { RiPaletteLine } from '@oxy.so/bloom/icons/RiPaletteLine';
import { Textarea } from '@oxy.so/bloom/textarea';
import { BloomColorScope } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { Text } from '@oxy.so/bloom/typography';
import { CameraCapture } from '@/components/Camera/CameraCapture';
import { useCaptureUpload } from '@/components/Camera/useCaptureUpload';
import { PostingRestricted } from '@/components/Trust/PostingRestricted';
import { useCanPost } from '@/hooks/useCanPost';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { UserAppearance } from '@/stores/appearanceStore';
import { confirmDialog } from '@/utils/alerts';
import { authenticatedClient } from '@/utils/api';
import { StoryMedia, type StoryStickerDraft } from './StoryMedia';
import {
  backgrounds,
  galleryCapture,
  storyPreview,
  storyRequest,
  type StoryCapture,
  validStorySticker,
} from './storyDraft';

interface StoryComposerProps {
  viewer: string;
  post?: HydratedPost;
  sticker?: StoryStickerDraft;
  signal: AbortSignal;
  onClose: () => void;
}

export default function StoryComposer(props: StoryComposerProps) {
  const { t } = useTranslation();
  const { user, canUsePrivateApi } = useAuth();
  const canPost = useCanPost();
  if (!canPost || !canUsePrivateApi || user?.id !== props.viewer || props.signal.aborted) {
    return (
      <View className="p-4 gap-3">
        {!canPost ? <PostingRestricted /> : <Text>{t('postActions.sessionLoading')}</Text>}
      </View>
    );
  }
  return <Editor {...props} />;
}

const noop = () => {};

function Editor({ viewer, post, sticker, signal, onClose }: StoryComposerProps) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { width, height } = useWindowDimensions();
  const foreground = useAppForeground();
  const { capture, isMounted } = usePublicationContinuation();
  const { upload, reset } = useCaptureUpload();
  const [camera, setCamera] = useState(false);
  const [media, setMedia] = useState<StoryCapture>();
  const [words, setWords] = useState('');
  const [color, setColor] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<'gallery' | 'everyone' | 'close_friends'>();
  // React state paints progress on the next render. Lock both publish buttons
  // immediately, including the private upload preceding POST /stories.
  const working = useRef(false);

  const chooseMedia = (next?: StoryCapture) => {
    reset();
    setFailed(false);
    setMedia(next);
    setCamera(false);
  };

  const gallery = async () => {
    const current = capture();
    if (!current || signal.aborted || working.current) return;
    working.current = true;
    setBusy('gallery');
    try {
      const result = await launchImageLibraryAsync({ mediaTypes: ['images', 'videos'] });
      if (result.canceled || !current() || signal.aborted) return;
      const selected = result.assets[0] && galleryCapture(result.assets[0]);
      if (selected) chooseMedia(selected);
      else toast(t('compose.media.invalidType'), { type: 'error' });
    } catch {
      if (current() && !signal.aborted) toast(t('common.error'), { type: 'error' });
    } finally {
      working.current = false;
      if (isMounted()) setBusy(undefined);
    }
  };

  const draft = { words, post, media, sticker, colors: backgrounds[color] };
  const sharingAnswer = sticker?.kind === 'answer';
  const ready =
    !failed &&
    (!sticker || (!post && validStorySticker(sticker))) &&
    (post
      ? post.metadata?.visibility === 'public'
      : Boolean(media || words.trim() || sharingAnswer));
  const publish = async (audience: 'everyone' | 'close_friends') => {
    const current = capture();
    if (!ready || !current || working.current || signal.aborted) return;
    working.current = true;
    setBusy(audience);
    let published = false;
    try {
      const uploaded = media && (await upload(media));
      if (!current() || signal.aborted) return;
      const payload = storyRequest(draft, audience, uploaded?.media.id);
      if (!payload) {
        toast(t('stories.create.failed'), { type: 'error' });
        return;
      }
      const { data } = await authenticatedClient.post<CreateStoryResponse>('/stories', payload, {
        signal,
      });
      if (!current() || signal.aborted) return;
      if (!data?.story?.id) {
        toast(t('stories.create.failed'), { type: 'error' });
        return;
      }
      published = true;
      // The first story unlocks New on the author's profile. A warm design can
      // outlive the home tray, which is discarded as soon as Home closes.
      client.setQueryData<UserAppearance | null>(
        viewerQueryKeys.appearanceForUser(viewer, viewer),
        (design) => (design ? { ...design, hasStories: true } : undefined),
      );
      void client.invalidateQueries({ queryKey: viewerQueryKeys.storyTray(viewer), exact: true });
      void client.invalidateQueries({
        queryKey: viewerQueryKeys.profileStories(viewer, viewer),
        exact: true,
      });
      toast(t('stories.create.shared'), { type: 'success' });
      onClose();
    } catch {
      if (current() && !signal.aborted) toast(t('stories.create.failed'), { type: 'error' });
    } finally {
      // Closing animates. Keep the successful submission locked through exit.
      if (!published && isMounted()) {
        working.current = false;
        setBusy(undefined);
      }
    }
  };

  const leave = async () => {
    if (working.current || signal.aborted) return;
    if (camera) {
      setCamera(false);
      return;
    }
    if (media || words.trim()) {
      const discard = await confirmDialog({
        title: t('stories.create.discardTitle'),
        okText: t('stories.create.discard'),
        cancelText: t('stories.create.keepEditing'),
        destructive: true,
        signal,
      });
      if (!discard || signal.aborted || working.current) return;
    }
    onClose();
  };

  // The same control handles the visible arrow and system Back. While a
  // publication is in flight, neither can dismiss the sheet over an upload.
  useDialogHeader({
    title: t(camera ? 'stories.create.camera' : 'stories.create.title'),
    showClose: false,
    onBack: busy ? undefined : leave,
  });

  if (camera) {
    return (
      <BloomColorScope mode="dark" asChild>
        <View style={{ height: height * 0.82, backgroundColor: '#000' }}>
          {foreground && (
            <CameraCapture
              showClose={false}
              onClose={() => setCamera(false)}
              onCaptured={(capture) => chooseMedia({ ...capture, fit: 'cover' })}
            />
          )}
        </View>
      </BloomColorScope>
    );
  }

  const placeholder =
    media || sharingAnswer ? t('stories.create.addCaption') : t('stories.create.wordsPlaceholder');
  const preview = storyPreview(draft);
  const controlsHeight = post ? 258 : 384;
  const frameWidth = Math.min(
    Math.max(1, width - 48),
    Math.max(140, ((height - controlsHeight) * 9) / 16),
    296,
  );
  return (
    <View testID="story-composer" className="gap-3 p-4">
      <View
        style={{
          width: frameWidth,
          alignSelf: 'center',
          aspectRatio: 9 / 16,
          borderRadius: 18,
          overflow: 'hidden',
        }}
      >
        <StoryMedia
          item={
            preview.kind === 'text' && !preview.text && !sharingAnswer
              ? { ...preview, text: placeholder }
              : preview
          }
          paused={!foreground || !!busy}
          muted
          failed={failed}
          onError={() => setFailed(true)}
          onReady={noop}
          onProgress={noop}
          onEnd={noop}
        />
        {sticker?.kind === 'add_yours' && (
          <View
            pointerEvents="none"
            className="absolute top-3 self-center rounded-full bg-black/60 px-3 py-1 max-w-[90%]"
          >
            <Text
              testID="story-prompt"
              variant="body-semibold"
              numberOfLines={1}
              style={{ color: 'white' }}
            >
              {sticker.prompt}
            </Text>
          </View>
        )}
      </View>
      <View className="flex-row justify-center gap-2">
        {!post && (
          <>
            <Button
              iconOnly
              icon={OxyCamera}
              accessibilityLabel={t('stories.create.camera')}
              disabled={!!busy}
              onPress={() => setCamera(true)}
            />
            <Button
              iconOnly
              icon={OxyImage}
              accessibilityLabel={t('stories.create.gallery')}
              disabled={!!busy}
              loading={busy === 'gallery'}
              onPress={gallery}
            />
          </>
        )}
        {media ? (
          <Button
            iconOnly
            icon={OxyClose}
            accessibilityLabel={t('common.remove')}
            disabled={!!busy}
            onPress={() => chooseMedia()}
          />
        ) : (
          <Button
            iconOnly
            icon={RiPaletteLine}
            accessibilityLabel={t('stories.create.ground')}
            disabled={!!busy}
            onPress={() => setColor((index) => (index + 1) % backgrounds.length)}
          />
        )}
      </View>
      {!post && (
        <Textarea
          testID="story-text"
          accessibilityLabel={placeholder}
          placeholder={placeholder}
          value={words}
          onValueChange={setWords}
          maxLength={MAX_STORY_TEXT_LENGTH}
          rows={2}
          disabled={!!busy}
          showCount
        />
      )}
      <View className="gap-2">
        <Button
          testID="story-share"
          accessibilityHint={t('stories.create.yourStoryDetail')}
          disabled={!ready || !!busy}
          loading={busy === 'everyone'}
          onPress={() => publish('everyone')}
        >
          {t(busy === 'everyone' ? 'stories.create.sharing' : 'stories.create.yourStory')}
        </Button>
        <Button
          testID="story-close-friends"
          accessibilityHint={t('stories.create.closeFriendsDetail')}
          disabled={!ready || !!busy}
          loading={busy === 'close_friends'}
          appearance="subtle"
          onPress={() => publish('close_friends')}
        >
          {t(
            busy === 'close_friends'
              ? 'stories.create.sharing'
              : 'stories.create.closeFriendsShort',
          )}
        </Button>
      </View>
    </View>
  );
}
