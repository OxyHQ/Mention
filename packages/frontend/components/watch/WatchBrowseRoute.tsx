import { lazy, Suspense } from 'react';
import { View } from 'react-native';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import type { BrowseTab } from './watchRoutes';

const loadWatch = () => import('./watchScreens');
export const LazyPlaylistDetail = lazy(() =>
  loadWatch().then(({ PlaylistDetail }) => ({ default: PlaylistDetail })),
);
export const LazyPlaylistQueue = lazy(() =>
  loadWatch().then(({ PlaylistQueue }) => ({ default: PlaylistQueue })),
);
export const LazyProfilePlaylists = lazy(() =>
  loadWatch().then(({ ProfilePlaylists }) => ({ default: ProfilePlaylists })),
);
const Catalog = lazy(() => loadWatch().then(({ WatchCatalog }) => ({ default: WatchCatalog })));
export const LazyWatchFilm = lazy(() =>
  loadWatch().then(({ WatchFilm }) => ({ default: WatchFilm })),
);

export function WatchBrowseRoute({ tab }: { tab: BrowseTab }) {
  return (
    <Suspense
      fallback={
        <View className="flex-1 bg-black">
          <Skeleton.Region testID="watch-spotlight-skeleton">
            <Skeleton.Box width="100%" height={420} />
          </Skeleton.Region>
        </View>
      }
    >
      <Catalog tab={tab} />
    </Suspense>
  );
}
