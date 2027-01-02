import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePreventRemove } from 'expo-router';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { PostVisibility } from '@mention/shared-types/post';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { useScheduleManager } from '@/hooks/useScheduleManager';
import { useSupervisionState } from '@/hooks/useSupervisionState';
import { useRouter } from '@/lib/navigation/router';
import { queryClient } from '@/lib/queryClient';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { usePostsStore } from '@/stores/postsStore';
import { confirmDialog, type ConfirmOptions } from '@/utils/alerts';
import { classifyApiError } from '@/utils/apiError';
import { useVideoAttachment } from './useVideoAttachment';
import {
  blankVideo,
  canPublishVideo,
  videoDestination,
  videoRequest,
  videoTitle,
  type VideoDetails,
} from './videoUploadDraft';

/** One editor per account. Uploading a private file is interruptible, whereas
 * sending the post has a single commit point and must never retry on its own. */
export function useVideoPublication() {
  const { t } = useTranslation();
  const { user, oxyServices } = useAuth();
  const router = useRouter();
  const panel = useOptionalPanelRouter();
  const supervision = useSupervisionState();
  const { capture, isMounted } = usePublicationContinuation();
  const createPost = usePostsStore((state) => state.createPost);
  const schedule = useScheduleManager({ t, toast });
  const { scheduledAt, formatScheduledLabel } = schedule;
  const [draft, setDraft] = useState(blankVideo);
  const [publishing, setPublishing] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const working = useRef(false);
  const dialog = useRef<AbortController | null>(null);
  const suggested = useRef('');
  const attachment = useVideoAttachment(
    () => working.current,
    (name) => {
      const previous = suggested.current;
      const title = videoTitle(name);
      suggested.current = title;
      setDraft((old) => (!old.title.trim() || old.title === previous ? { ...old, title } : old));
    },
  );
  const { video } = attachment;
  const ready = supervision.ready && !supervision.isError;
  const dirty = Boolean(video);
  const disabled = publishing || leaving;
  const canPublish = Boolean(
    ready &&
      !disabled &&
      !attachment.choosing &&
      !attachment.busy &&
      canPublishVideo(draft, video?.fileId),
  );

  // An account can become supervised while the picker or a confirmation is
  // open. Staying private afterwards avoids making a draft public implicitly.
  const policy = useRef({ supervision, visibility: draft.visibility });
  useLayoutEffect(() => {
    policy.current = { supervision, visibility: draft.visibility };
  }, [supervision, draft.visibility]);
  if (supervision.supervised && draft.visibility !== PostVisibility.PRIVATE) {
    setDraft({ ...draft, visibility: PostVisibility.PRIVATE });
  }

  useLayoutEffect(() => () => dialog.current?.abort(), []);
  const ask = async (options: ConfirmOptions) => {
    const controller = new AbortController();
    dialog.current = controller;
    try {
      return await confirmDialog({ ...options, signal: controller.signal });
    } finally {
      dialog.current = null;
    }
  };

  const back = () => (router.canGoBack() ? router.back() : router.replace('/clips'));
  const disablePrevention = usePreventRemove(
    dirty && !leaving && !panel,
    ({ repeat }) => void leave(repeat),
  );

  async function leave(repeat?: () => void) {
    if (working.current) return;
    working.current = true;
    if (
      dirty &&
      !(await ask({
        title: t('videoUpload.discardTitle'),
        message: t('videoUpload.discardMessage'),
        okText: t('common.discard'),
        cancelText: t('compose.keepEditing'),
        destructive: true,
      }))
    ) {
      working.current = false;
      return;
    }
    if (!isMounted()) return;
    attachment.discard();
    setLeaving(true);
    if (repeat) return repeat();
    disablePrevention();
    back();
  }

  const publish = async () => {
    const fileId = video?.fileId;
    const current = capture();
    if (!canPublish || !fileId || working.current || !current) return;
    working.current = true;
    let confirmed = false;
    try {
      // A lost response is ambiguous. Retain the file and draft, require an
      // explicit decision before a second POST, and never repeat the upload.
      if (
        uncertain &&
        !(await ask({
          title: t('videoUpload.unconfirmed'),
          okText: t('common.tryAgain'),
          cancelText: t('compose.keepEditing'),
        }))
      )
        return;
      const { supervision: latest, visibility } = policy.current;
      if (!current() || !latest.ready || latest.isError) return;
      if (scheduledAt && !(scheduledAt.getTime() > Date.now())) {
        toast(t('compose.schedule.futureRequired'), { type: 'error' });
        return;
      }
      setPublishing(true);
      const result = await createPost(
        videoRequest(fileId, { ...draft, visibility }, latest.supervised, scheduledAt),
        { includePost: true },
      );
      if (!current()) return;
      confirmed = true;
      if (video.unlinked && video.coverTime !== undefined) {
        try {
          await oxyServices.assets.setPoster(fileId, { timeSec: video.coverTime });
        } catch {
          if (current()) toast(t('videoUpload.coverFailed'), { type: 'error' });
        }
        if (!current()) return;
      }
      const scheduled = result.post?.metadata?.status === 'scheduled' || Boolean(scheduledAt);
      setLeaving(true);
      disablePrevention();
      if (scheduled) {
        void queryClient.invalidateQueries({ queryKey: viewerQueryKeys.scheduledPosts(user?.id) });
        if (scheduledAt)
          toast(t('compose.schedule.success', { time: formatScheduledLabel(scheduledAt) }), {
            type: 'success',
          });
        back();
      } else {
        toast(t('compose.published'), { type: 'success' });
        router.replace(videoDestination(result, fileId, video.aspectRatio));
      }
    } catch (error) {
      if (!current()) return;
      if (confirmed) {
        // Local cleanup or navigation cannot undo a publication.
        back();
        return;
      }
      const { reason, normalized } = classifyApiError(error);
      const rejected =
        normalized.status &&
        normalized.status >= 400 &&
        normalized.status < 500 &&
        normalized.status !== 408;
      if (!rejected) setUncertain(true);
      const message =
        normalized.code === 'MENTION_PLUS_REQUIRED'
          ? t('videoUpload.scheduleRequiresPlus')
          : reason === 'rateLimited'
            ? t('compose.errors.rateLimited')
            : rejected
              ? t('compose.errors.publishFailedDetail', { detail: normalized.message })
              : t('videoUpload.unconfirmed');
      toast(message, { type: 'error' });
    } finally {
      if (!confirmed && isMounted()) {
        working.current = false;
        setPublishing(false);
      }
    }
  };

  function update(fields: Partial<VideoDetails>) {
    if (working.current) return;
    setDraft((old) => ({ ...old, ...fields }));
  }
  return {
    draft,
    update,
    attachment,
    disabled,
    canPublish,
    publishing,
    uncertain,
    schedule,
    supervision,
    ready,
    leave,
    publish,
  };
}
