import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { WatchSpot } from './watchHistory';
import { ResumeBar } from './ResumeBar';

type Props = {
  postId: string;
  mediaIndex: number;
  position?: number;
  duration?: number | null;
};

/** A mounted card observes just its own post. It never fetches a position.
 * A null spot (deleted) or a different attachment supersedes the hydrated one. */
function ReaderBar({
  viewerId,
  postId,
  mediaIndex,
  position,
  duration,
}: Props & { viewerId: string }) {
  const client = useQueryClient();
  const { data: spot } = useQuery<WatchSpot>({
    queryKey: viewerQueryKeys.watchPosition(viewerId, postId),
    queryFn: skipToken,
    initialData: () =>
      client.getQueryData(viewerQueryKeys.watchHistoryCleared(viewerId)) ? null : undefined,
    initialDataUpdatedAt: 0,
  });
  const current =
    spot === undefined ? position : spot?.mediaIndex === mediaIndex ? spot.position : undefined;
  return <ResumeBar position={current} duration={spot?.duration ?? duration} />;
}

export function ViewerResumeBar(props: Props) {
  const { user, canUsePrivateApi } = useAuth();
  return canUsePrivateApi && user?.id ? <ReaderBar {...props} viewerId={user.id} /> : null;
}
