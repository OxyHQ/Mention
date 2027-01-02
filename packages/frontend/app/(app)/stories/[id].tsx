import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { Loading } from '@oxy.so/bloom/loading';
import { Screen, useScreenVisible } from '@oxy.so/bloom/screen';
import { SEO } from '@/components/SEO';
import { EmptyState } from '@/components/common/EmptyState';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { storyLinkId } from '@/components/Stories/storyReel';
import { useStoryAccess } from '@/components/Stories/useStoryAccess';
import { useStoryReel } from '@/components/Stories/useStoryReel';
import { useLocalSearchParams, useRouter } from '@/lib/navigation/router';
import { classifyFeedFailure, isRetryableFeedFailure } from '@/utils/feedRetry';

const StoryDialog = lazy(() => import('@/components/Stories/StoryDialog'));

function LoadingStory() {
  const { t } = useTranslation();
  return <Loading accessibilityLabel={t('stories.loading')} />;
}

function Unavailable({ retry }: { retry?: () => Promise<void> }) {
  const { t } = useTranslation();
  const router = useRouter();
  const back = () => (router.canGoBack() ? router.back() : router.replace('/'));
  return retry ? (
    <EmptyState
      error={{ title: t('common.error'), message: t('stories.loadFailed'), onRetry: retry }}
      footer={
        <Button appearance="subtle" onPress={back}>
          {t('common.goBack')}
        </Button>
      }
    />
  ) : (
    <EmptyState
      title={t('stories.notFound')}
      subtitle={t('stories.notFoundDetail')}
      action={{ label: t('common.goBack'), onPress: back }}
    />
  );
}

function Reel({ id, viewer }: { id: string; viewer: string | null }) {
  const router = useRouter();
  const { dialog, pending, retry, error, closed } = useStoryReel(
    { source: 'link', id, viewer },
    (author) => {
      router.replace(profileHrefForUser(author) ?? '/');
    },
  );
  if (closed) return null;
  if (pending) return <LoadingStory />;
  if (error && isRetryableFeedFailure(classifyFeedFailure(error)))
    return <Unavailable retry={retry} />;
  if (!dialog) return <Unavailable />;
  return (
    <Suspense fallback={<LoadingStory />}>
      <StoryDialog {...dialog} />
    </Suspense>
  );
}

function StoryLink() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = storyLinkId(params.id);
  const { viewer, pending, epoch } = useStoryAccess();
  const visible = useScreenVisible();
  if (!visible) return null;
  if (pending) return <LoadingStory />;
  if (!id || viewer === undefined) return <Unavailable />;
  return <Reel key={JSON.stringify([viewer, epoch, id])} id={id} viewer={viewer} />;
}

export default function StoryLinkScreen() {
  const { t } = useTranslation();
  return (
    <>
      <SEO title={t('stories.story')} robots="noindex,nofollow" />
      <Screen bottomBar={null}>
        <StoryLink />
      </Screen>
    </>
  );
}
