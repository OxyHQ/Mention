import { lazy, Suspense } from 'react';
import {
  FeedSkeleton,
  ListSkeleton,
  MediaGridSkeleton,
} from '@/components/loading/ContentSkeleton';
import type { ProfileContentProps } from './types';
import type { ProfileTabsRuntimeProps } from './ProfileTabs';

// Person and channel routes request the same chunk on first display. Keep
// the profile chrome and active tab mounted as the URL changes.
const Body = lazy(() => import('./ProfileBody'));

export function ProfileContent(props: ProfileContentProps) {
  return <Body summary={props} />;
}

export function ProfileTabs(props: ProfileTabsRuntimeProps) {
  const feed = ['posts', 'replies', 'likes', 'reposts', 'mentions'].includes(props.tab);
  const grid =
    props.tab === 'media' ||
    props.tab === 'watch' ||
    props.tab === 'clips' ||
    props.tab === 'playlists';
  // Begin loading beside the profile query. The shell already owns the
  // skeleton until that query supplies a profile or a federated actor.
  const pending = !props.profileId && !props.actorUri;
  return (
    <Suspense
      fallback={
        pending ? null : grid ? (
          <MediaGridSkeleton />
        ) : feed ? (
          <FeedSkeleton count={2} />
        ) : (
          <ListSkeleton />
        )
      }
    >
      <Body tabs={props} />
    </Suspense>
  );
}
