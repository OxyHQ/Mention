import { FeedSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { preloadCompactReplyComposer } from '@/components/Post/compactReplyComposerLoader';
import { lazy, Suspense } from 'react';
import type { VideoRepliesProps } from './VideoReplies.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

// The supporting-panel host is the sole lazy boundary for replies; their
// composer is its own chunk on the web, fetched alongside.
const VideoReplies = lazy(() =>
  Promise.all([import('./VideoReplies.bloom'), preloadCompactReplyComposer()]).then(([module]) => ({
    default: (props: object) => toElement(module.VideoReplies(props as never)),
  })),
);

export function LazyVideoReplies(props: VideoRepliesProps) {
  return (
    <Suspense fallback={toElement(FeedSkeleton())}>
      <VideoReplies {...props} />
    </Suspense>
  );
}
