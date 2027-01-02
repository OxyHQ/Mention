import { withCalendar } from '@/components/forms/formChunks';
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { Button } from '@oxy.so/bloom/button';
import { Field } from '@oxy.so/bloom/field';
import { Loading } from '@oxy.so/bloom/loading';
import { formatBytes, formatPercent } from '@oxy.so/bloom/locale';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen } from '@oxy.so/bloom/screen';
import { SelectField } from '@oxy.so/bloom/select';
import { Meter } from '@oxy.so/bloom/stat-bar';
import { Switch } from '@oxy.so/bloom/switch';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { Textarea } from '@oxy.so/bloom/textarea';
import { Text } from '@oxy.so/bloom/typography';
import { MAX_POST_TEXT_LENGTH, PostVisibility } from '@mention/shared-types/post';
import { COMMUNITY_POST_TITLE_MAX_LENGTH } from '@mention/shared-types/community';
import { ReplySettingsMenu } from '@/components/Compose/ReplySettingsMenu';
import { PostingRestricted } from '@/components/Trust/PostingRestricted';
import { useVideoPublication } from '@/components/videos/useVideoPublication';
import { opensInClips, type VideoAudience } from '@/components/videos/videoUploadDraft';
import { useCanPost } from '@/hooks/useCanPost';
import { subscribeAccount } from '@/lib/accountScope';
import { useRouter } from '@/lib/navigation/router';

const ScheduleSheet = lazy(() => withCalendar(import('@/components/Compose/ScheduleSheet')));
const VideoPreview = lazy(() =>
  import('@/components/videos/VideoUploadPreview').then((module) => ({
    default: module.VideoUploadPreview,
  })),
);

type Editor = ReturnType<typeof useVideoPublication>;

export default function VideoUploadRoute() {
  const { t } = useTranslation();
  const router = useRouter();
  const { user, canUsePrivateApi, isAuthResolved, signIn, oxyServices } = useAuth();
  const canPost = useCanPost();
  // Switching away and back to the same account also invalidates a picker,
  // its file URLs and any pending confirmation. A token refresh does not.
  const epoch = useSyncExternalStore(
    subscribeAccount,
    () => oxyServices.http.getSessionEpoch(),
    () => 0,
  );
  if (!canPost) return <PostingRestricted />;
  if (user?.id && canUsePrivateApi) return <VideoUploadEditor key={`${user.id}:${epoch}`} />;
  return (
    <Screen
      scroll="auto"
      testID="video-upload-screen"
      header={
        <PageHeader
          title={t('videos.upload')}
          onBack={() => (router.canGoBack() ? router.back() : router.replace('/clips'))}
        />
      }
    >
      <View className="p-5">
        {isAuthResolved ? (
          <Button onPress={() => void signIn().catch(() => {})}>{t('auth.banner.signIn')}</Button>
        ) : (
          <Loading accessibilityLabel={t('common.loading')} />
        )}
      </View>
    </Screen>
  );
}

function VideoUploadEditor() {
  const { t } = useTranslation();
  const editor = useVideoPublication();
  const { attachment, disabled, canPublish, publishing, schedule, uncertain } = editor;
  return (
    <Screen
      scroll="auto"
      testID="video-upload-screen"
      header={<PageHeader title={t('videos.upload')} onBack={() => void editor.leave()} />}
    >
      <View className="w-full max-w-2xl gap-4 self-center p-5">
        <VideoFile attachment={attachment} disabled={disabled} />
        {attachment.video && <VideoFields editor={editor} />}
        {uncertain && <Text accessibilityRole="alert">{t('videoUpload.unconfirmed')}</Text>}
        <Button
          testID="video-upload-publish"
          tone="action"
          loading={publishing}
          disabled={!canPublish}
          onPress={() => void editor.publish()}
        >
          {schedule.scheduledAt ? t('compose.schedule.apply') : t('videos.publish')}
        </Button>
      </View>
    </Screen>
  );
}

function VideoFile({ attachment, disabled }: Pick<Editor, 'attachment' | 'disabled'>) {
  const { t, i18n } = useTranslation();
  const { video, progress, busy, choosing, failed, chooseLibrary } = attachment;
  const label =
    progress?.phase === 'hash'
      ? t('camera.preparing')
      : progress?.phase === 'verify'
        ? t('state.processing')
        : t('state.uploading');
  const fraction =
    progress && progress.phase !== 'verify' && progress.total > 0
      ? Math.min(1, Math.max(0, progress.loaded / progress.total))
      : undefined;
  return (
    <>
      {video && (
        <>
          <Suspense fallback={<Loading accessibilityLabel={t('common.loading')} />}>
            <VideoPreview
              video={video}
              destination={opensInClips(video.aspectRatio) ? 'clips' : 'watch'}
              disabled={disabled}
              updateFrame={attachment.updateFrame}
            />
          </Suspense>
          {video.local?.name && (
            <Text numberOfLines={2}>
              {video.local.name}
              {video.size ? ` · ${formatBytes(video.size, i18n.language)}` : ''}
            </Text>
          )}
        </>
      )}
      {busy ? (
        <>
          <Text>
            {label}
            {fraction !== undefined ? ` ${formatPercent(fraction, i18n.language)}` : ''}
          </Text>
          <Meter
            accessibilityLabel={label}
            role="progressbar"
            value={fraction ?? 0}
            indeterminate={fraction === undefined}
          />
          <Button testID="video-upload-cancel" appearance="outline" onPress={attachment.cancel}>
            {t('common.cancel')}
          </Button>
        </>
      ) : (
        <>
          {(failed || video?.cancelled) && (
            <>
              <Text accessibilityRole="alert">
                {failed ? t('camera.uploadFailed') : t('videoUpload.cancelled')}
              </Text>
              <Button
                testID="video-upload-retry"
                disabled={disabled || choosing}
                onPress={attachment.retry}
              >
                {t('common.retry')}
              </Button>
            </>
          )}
          <Button
            testID="video-upload-choose"
            appearance="outline"
            loading={choosing}
            disabled={disabled || choosing}
            onPress={() => void attachment.chooseDevice()}
          >
            {video ? t('videos.replaceFile') : t('videos.chooseFile')}
          </Button>
          {chooseLibrary && (
            <Button
              testID="video-upload-oxy"
              appearance="plain"
              disabled={disabled || choosing}
              onPress={chooseLibrary}
            >
              {t('videoUpload.fromOxy')}
            </Button>
          )}
        </>
      )}
    </>
  );
}

function VideoFields({ editor }: { editor: Editor }) {
  const { t } = useTranslation();
  const { draft, update, disabled, schedule, supervision, ready } = editor;
  const { scheduledAt, formatScheduledLabel, openScheduleSheet } = schedule;
  return (
    <>
      <Field label={t('videos.uploadTitle')} required>
        <TextFieldInput
          testID="video-upload-title"
          label={t('videos.uploadTitle')}
          placeholder={null}
          value={draft.title}
          maxLength={COMMUNITY_POST_TITLE_MAX_LENGTH}
          editable={!disabled}
          onChangeText={(title) => update({ title })}
        />
      </Field>
      <Textarea
        testID="video-upload-description"
        label={t('videos.uploadDescription')}
        value={draft.description}
        maxLength={MAX_POST_TEXT_LENGTH}
        disabled={disabled}
        rows={4}
        showCount
        onChangeText={(description) => update({ description })}
      />
      {supervision.isError ? (
        <>
          <Text accessibilityRole="alert">{t('safety.checkFailed')}</Text>
          <Button appearance="outline" onPress={() => void supervision.refresh()}>
            {t('common.tryAgain')}
          </Button>
        </>
      ) : !ready ? (
        <Loading accessibilityLabel={t('common.loading')} />
      ) : supervision.supervised ? (
        <Text testID="video-upload-protected">{t('safety.privatePost')}</Text>
      ) : (
        <SelectField<VideoAudience>
          testID="video-upload-audience"
          label={t('videoUpload.visibility')}
          items={[
            { value: PostVisibility.PUBLIC, label: t('compose.audience.public') },
            { value: PostVisibility.FOLLOWERS_ONLY, label: t('settings.privacy.followersOnly') },
            { value: PostVisibility.PRIVATE, label: t('videoUpload.onlyMe') },
          ]}
          value={draft.visibility}
          onValueChange={(visibility) => update({ visibility })}
          disabled={disabled}
        />
      )}
      <View className="flex-row items-center gap-3">
        <Text className="flex-1">{t('post.contentWarning')}</Text>
        <Switch
          testID="video-upload-sensitive"
          accessibilityLabel={t('post.contentWarning')}
          checked={draft.sensitive}
          disabled={disabled}
          onCheckedChange={(sensitive) => update({ sensitive })}
        />
      </View>
      <ReplySettingsMenu
        replyPermission={draft.replyPermission}
        onReplyPermissionChange={(replyPermission) => update({ replyPermission })}
        quotesDisabled={draft.quotesDisabled}
        onQuotesDisabledChange={(quotesDisabled) => update({ quotesDisabled })}
      >
        <Button disabled={disabled} appearance="outline" testID="video-upload-replies">
          {draft.replyPermission.includes('anyone') && !draft.quotesDisabled
            ? t('compose.replySettings.anyoneCanInteract')
            : t('compose.replySettings.limited')}
        </Button>
      </ReplySettingsMenu>
      <View className="flex-row items-center gap-3">
        <Text className="flex-1">{t('videoUpload.reviewReplies')}</Text>
        <Switch
          testID="video-upload-review"
          accessibilityLabel={t('videoUpload.reviewReplies')}
          checked={draft.reviewReplies}
          disabled={disabled || draft.replyPermission.includes('nobody')}
          onCheckedChange={(reviewReplies) => update({ reviewReplies })}
        />
      </View>
      <Button
        testID="video-upload-schedule"
        appearance="outline"
        disabled={disabled}
        onPress={() => openScheduleSheet(ScheduleSheet)}
      >
        {scheduledAt
          ? t('compose.schedule.set', { time: formatScheduledLabel(scheduledAt) })
          : t('compose.schedule.title')}
      </Button>
    </>
  );
}
