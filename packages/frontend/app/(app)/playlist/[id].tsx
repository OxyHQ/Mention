import { Suspense } from 'react';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import { LazyPlaylistDetail } from '@/components/watch/WatchBrowseRoute';

export default function PlaylistRoute() {
  return (
    <Suspense fallback={<ListSkeleton />}>
      <LazyPlaylistDetail />
    </Suspense>
  );
}
