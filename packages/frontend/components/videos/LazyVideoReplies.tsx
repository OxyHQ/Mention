import { FeedSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import { lazy, Suspense } from 'react';
import type { VideoRepliesProps } from './VideoReplies.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

// The supporting-panel host is the sole lazy boundary for replies and their composer.
const VideoReplies = lazy(() =>
  import('./VideoReplies.bloom').then((module) => ({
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
