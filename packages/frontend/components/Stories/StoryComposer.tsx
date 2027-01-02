import { lazy, Suspense, useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { useTranslation } from 'react-i18next';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { useQueryClient } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types/post';
import {
  MAX_STORY_OVERLAYS,
  MAX_STORY_TEXT_LENGTH,
  type CreateStoryResponse,
} from '@mention/shared-types/story';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { useAppForeground } from '@oxy.so/bloom/hooks';
import { OxyCamera } from '@oxy.so/bloom/icons/OxyCamera';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { OxyImage } from '@oxy.so/bloom/icons/OxyImage';
import { OxyEmotionHappy } from '@oxy.so/bloom/icons/OxyEmotionHappy';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { Loading } from '@oxy.so/bloom/loading';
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
import { DraftConflictError } from '@/utils/draftSession';
import { authenticatedClient } from '@/utils/api';
import { StoryMedia, type StoryStickerDraft } from './StoryMedia';
import {
  backgrounds,
  galleryCapture,
  seedLayers,
  storyPreview,
  storyRequest,
  type StoryCapture,
  validStorySticker,
} from './storyDraft';
import { StoryDraftExit, StoryDraftShelf } from './StoryDraftPrompt';
import { deleteStoryDraft, type SavedStory } from './storyDraftShelf';
import { StoryStickerCanvas } from './StoryStickerCanvas';
import { stickerTitle, type StickerPage } from './storyStickerPages';
import { addLayer, canAddLayer, isFileId, moveLayer, type NewLayer } from './storyLayerDraft';

const StickerTray = lazy(() => import('./StoryStickerTray'));
const CloseFriends = lazy(() => import('./CloseFriends'));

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
  // A seeded entry must never replace or display an unrelated saved story.
  if (props.post || props.sticker) return <Editor {...props} />;
  return (
    <StoryDraftShelf key={props.viewer} {...props}>
      {(saved) => <Editor {...props} saved={saved} sticker={saved?.sticker} />}
    </StoryDraftShelf>
  );
}

const noop = () => {};

function Editor({
  viewer,
  post,
  sticker,
  signal,
  onClose,
  saved,
}: StoryComposerProps & { saved?: SavedStory }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { width, height } = useWindowDimensions();
  const foreground = useAppForeground();
  const { capture, isMounted } = usePublicationContinuation();
  const { upload, reset } = useCaptureUpload();
  const { upload: uploadPhoto } = useCaptureUpload();
  const [page, setPage] = useState<StickerPage | 'friends'>();
  const [initialLayers] = useState(() => saved?.layers ?? seedLayers(sticker));
  const [layers, setLayers] = useState(initialLayers);
  const [selected, setSelected] = useState<string>();
  const photoUploads = useRef(new Map<string, string>());
  const [camera, setCamera] = useState(false);
  const [media, setMedia] = useState<StoryCapture | undefined>(saved?.media);
  const [words, setWords] = useState(saved?.words ?? '');
  const [color, setColor] = useState(saved?.color ?? 0);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<
    'gallery' | 'sticker' | 'friends' | 'everyone' | 'close_friends'
  >();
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

  const draft = { words, post, media, sticker, layers, colors: backgrounds[color] };
  const preview = storyPreview(draft);
  const sharingAnswer = layers.some((layer) => layer.question?.answer);
  const ready =
    !failed &&
    preview.overlays.length <= MAX_STORY_OVERLAYS &&
    (!sticker || (!post && validStorySticker(sticker))) &&
    (post
      ? post.metadata?.visibility === 'public'
      : Boolean(media || words.trim() || layers.length));

  const insert = (entry: NewLayer) => {
    if (signal.aborted || !capture()) return;
    if (!canAddLayer(preview.overlays, entry.kind)) {
      toast(t('stories.create.full'), { type: 'info' });
      return;
    }
    setLayers((previous) => addLayer(previous, entry));
    setSelected(undefined);
    setPage(undefined);
  };

  // Album, camera and catalogue selection can all resolve after a reader
  // change. Only this sheet's current session can receive the chosen asset.
  const choose = async (action: () => Promise<NewLayer | undefined>) => {
    const current = capture();
    if (!current || signal.aborted || working.current) return;
    working.current = true;
    setBusy('sticker');
    try {
      const entry = await action();
      if (entry && current() && !signal.aborted) insert(entry);
    } catch {
      if (current() && !signal.aborted) toast(t('stories.actionFailed'), { type: 'error' });
    } finally {
      working.current = false;
      if (isMounted()) setBusy(undefined);
    }
  };

  const publish = async (audience: 'everyone' | 'close_friends') => {
    const current = capture();
    if (!ready || !current || working.current || signal.aborted) return;
    working.current = true;
    setBusy(audience);
    let published = false;
    try {
      const uploaded = media && (await upload(media));
      if (!current() || signal.aborted) return;
      if (media && !uploaded) throw new Error('Story upload failed');
      const uploads = new Map<string, string>();
      for (const layer of layers) {
        if (layer.kind !== 'photo' || !layer.capture) continue;
        const uri = layer.capture.uri;
        let id = photoUploads.current.get(uri);
        if (!id) {
          const result = await uploadPhoto(layer.capture);
          if (!current() || signal.aborted) return;
          if (!isFileId(result?.media.id)) throw new Error('Story photo upload failed');
          id = result.media.id;
          photoUploads.current.set(uri, id);
        }
        uploads.set(layer.id, id);
      }
      const payload = storyRequest(draft, audience, uploaded?.media.id, uploads);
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
      // Only the reopened revision belongs to this confirmed publication.
      if (saved) {
        try {
          await deleteStoryDraft(
            { viewer, current: () => current() && !signal.aborted },
            saved.revision,
          );
        } catch (error) {
          if (!(error instanceof DraftConflictError) && current() && !signal.aborted)
            toast(t('compose.deleteDraftError'), { type: 'error' });
        }
        if (!current() || signal.aborted) return;
      }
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
    if (page) {
      setPage(page === 'chips' || page === 'friends' ? undefined : 'chips');
      return;
    }
    if (camera) {
      setCamera(false);
      return;
    }
    const changed =
      media !== saved?.media ||
      words.trim() !== (saved?.words.trim() ?? '') ||
      layers !== initialLayers ||
      color !== (saved?.color ?? 0);
    if (changed && !post && (media || words.trim() || layers.length)) {
      working.current = true;
      setAsking(true);
      return;
    }
    if (changed && (post || saved || layers !== initialLayers)) {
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
    title: t(
      page === 'friends'
        ? 'stories.create.closeFriendsShort'
        : page
          ? stickerTitle(page)
          : camera
            ? 'stories.create.camera'
            : saved
              ? 'stories.create.draftEditing'
              : 'stories.create.title',
    ),
    showClose: false,
    onBack: busy || asking ? undefined : leave,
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

  if (page === 'friends') {
    return (
      <View className="p-4">
        <Suspense fallback={<Loading accessibilityLabel={t('common.loading')} />}>
          <CloseFriends
            owner={viewer}
            signal={signal}
            onSaving={(saving) => {
              if (!isMounted() || signal.aborted) return;
              working.current = saving;
              setBusy(saving ? 'friends' : undefined);
            }}
          />
        </Suspense>
      </View>
    );
  }

  if (page) {
    return (
      <BloomColorScope mode="dark" asChild>
        <View className="bg-background">
          <Suspense fallback={<Loading accessibilityLabel={t('common.loading')} />}>
            <StickerTray
              page={page}
              layers={preview.overlays}
              signal={signal}
              onPage={setPage}
              onAdd={(entry) => {
                if (!working.current) insert(entry);
              }}
              choose={choose}
              busy={!!busy}
            />
          </Suspense>
        </View>
      </BloomColorScope>
    );
  }

  const placeholder =
    media || sharingAnswer ? t('stories.create.addCaption') : t('stories.create.wordsPlaceholder');
  const controlsHeight = post ? 302 : 428;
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
            preview.kind === 'text' && !preview.text && !preview.overlays.length
              ? { ...preview, text: placeholder }
              : preview
          }
          separateLayers
          paused={!foreground || !!busy || asking}
          muted
          failed={failed}
          onError={() => setFailed(true)}
          onReady={noop}
          onProgress={noop}
          onEnd={noop}
        />
        {!!preview.overlays.length && (
          <StoryStickerCanvas
            width={frameWidth}
            layers={preview.overlays}
            disabled={!!busy || !foreground}
            onPlace={(id, placement) => {
              if (working.current) return;
              setLayers((old) => moveLayer(old, id, placement));
              setSelected(undefined);
            }}
            onSelect={(layer) => {
              if (working.current) return;
              setSelected((id) => (id === layer.id ? undefined : layer.id));
              setLayers((old) =>
                old.at(-1)?.id === layer.id
                  ? old
                  : [...old.filter((item) => item.id !== layer.id), layer],
              );
            }}
          />
        )}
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
      <View className="flex-row flex-wrap justify-center gap-2">
        <Button
          iconOnly
          icon={OxyEmotionHappy}
          testID="story-add-sticker"
          accessibilityLabel={t('stories.create.stickers')}
          disabled={!!busy}
          onPress={() => setPage('chips')}
        />
        {selected && (
          <Button
            iconOnly
            icon={RiDeleteBinLine}
            testID="story-remove-sticker"
            accessibilityLabel={t('common.remove')}
            disabled={!!busy}
            onPress={() => {
              setLayers((old) => moveLayer(old, selected));
              setSelected(undefined);
            }}
          />
        )}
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
          disabled={!!busy || asking}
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
        <Button
          testID="story-edit-close-friends"
          size="sm"
          appearance="plain"
          tone="neutral"
          disabled={!!busy}
          onPress={() => {
            if (!working.current && !signal.aborted) setPage('friends');
          }}
        >
          {t('stories.closeFriends.edit')}
        </Button>
      </View>
      {asking && (
        <StoryDraftExit
          viewer={viewer}
          signal={signal}
          revision={saved?.revision}
          value={{ words, color, media, layers, sticker }}
          onStay={() => {
            working.current = false;
            setAsking(false);
          }}
          onClose={() => {
            setAsking(false);
            onClose();
          }}
        />
      )}
    </View>
  );
}
