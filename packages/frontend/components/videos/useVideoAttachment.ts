import { useEffect, useRef, useState } from 'react';
import { getDocumentAsync } from 'expo-document-picker';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { toast } from '@oxy.so/bloom/toast';
import { useCaptureUpload, type LocalCapture } from '@/components/Camera/useCaptureUpload';
import { useMediaPicker } from '@/hooks/useMediaPicker';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { pickedVideo } from './videoUploadDraft';

export interface VideoAttachment {
  local?: LocalCapture;
  size?: number;
  fileId?: string;
  unlinked?: boolean;
  cancelled?: boolean;
  aspectRatio?: number;
  coverTime?: number;
}

function releasePreview(uri?: string) {
  if (uri?.startsWith('blob:')) URL.revokeObjectURL(uri);
}

/** Device picks upload privately through the same cancellable Oxy transfer as
 * Stories. A file already in the reader's Oxy library never uploads again. */
export function useVideoAttachment(locked: () => boolean, suggestTitle: (name: string) => void) {
  const { t } = useTranslation();
  const { showBottomSheet } = useAuth();
  const { capture, isMounted } = usePublicationContinuation();
  const { openMediaPicker } = useMediaPicker({ showBottomSheet, t });
  const { upload, reset, progress, busy, failed } = useCaptureUpload();
  const [video, setVideo] = useState<VideoAttachment>();
  const [choosing, setChoosing] = useState(false);
  const picker = useRef(0);
  const pending = useRef<symbol | null>(null);
  const uri = video?.local?.uri;
  useEffect(() => () => releasePreview(uri), [uri]);

  const transfer = async (local: LocalCapture) => {
    const current = capture();
    if (!current || pending.current || locked()) return;
    const attempt = Symbol();
    pending.current = attempt;
    const result = await upload(local);
    if (pending.current !== attempt) return;
    pending.current = null;
    if (!result || !current()) return;
    setVideo((v) =>
      v?.local === local ? { ...v, fileId: result.media.id, unlinked: result.unlinked } : v,
    );
  };

  const chooseDevice = async () => {
    const current = capture();
    if (!current || pending.current || locked()) return;
    const request = ++picker.current;
    setChoosing(true);
    try {
      // File is directly consumable in browsers. Never turn a movie into base64.
      const result = await getDocumentAsync({
        type: 'video/*',
        multiple: false,
        copyToCacheDirectory: true,
        base64: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const local = asset && pickedVideo(asset);
      if (request !== picker.current || !current() || locked() || !local) {
        releasePreview(asset?.uri);
        if (!local && current()) toast(t('compose.media.invalidType'), { type: 'error' });
        return;
      }
      reset();
      setVideo({ local, size: asset.size });
      suggestTitle(asset.name);
      void transfer(local);
    } catch {
      if (current()) toast(t('compose.media.attachFailed'), { type: 'error' });
    } finally {
      if (isMounted() && request === picker.current) setChoosing(false);
    }
  };

  const chooseLibrary = () => {
    const current = capture();
    if (!current || pending.current || locked()) return;
    const request = ++picker.current;
    openMediaPicker(
      ([file]) => {
        if (!current() || request !== picker.current || locked() || !file) return;
        // The library identifies an owned file. Never treat a URL as a preview or post id.
        if (file.type !== 'video' || !file.id?.trim() || /[/:?#\\]/.test(file.id)) {
          toast(t('compose.media.invalidType'), { type: 'error' });
          return;
        }
        picker.current += 1;
        reset();
        setVideo({ fileId: file.id });
        suggestTitle('');
      },
      { videoOnly: true },
    );
  };

  const discard = () => {
    picker.current += 1;
    pending.current = null;
    reset();
  };
  const cancel = () => {
    if (locked() || !pending.current) return;
    discard();
    setVideo((v) => v && { ...v, cancelled: true });
  };
  const retry = () => {
    if (!video?.local || video.fileId || pending.current || locked()) return;
    setVideo({ ...video, cancelled: false });
    void transfer(video.local);
  };

  const updateFrame = (details: Pick<VideoAttachment, 'aspectRatio' | 'coverTime'>) => {
    setVideo((v) =>
      v && (video?.local ? v.local === video.local : !v.local && v.fileId === video?.fileId)
        ? { ...v, ...details }
        : v,
    );
  };
  return {
    video,
    busy,
    progress,
    failed,
    choosing,
    cancel,
    retry,
    chooseDevice,
    discard,
    chooseLibrary: showBottomSheet ? chooseLibrary : undefined,
    updateFrame,
  };
}
