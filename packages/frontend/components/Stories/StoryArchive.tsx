import { lazy, Suspense, useState } from 'react';
import type { PostUser } from '@mention/shared-types/post';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import { useAuth } from '@oxy.so/services/ui/client';
import { ArchiveGrid, type PickerProps } from './ArchiveGrid';
export { StoryThumbnail } from './ArchiveGrid';
import { useStoryArchive, useStoryReader } from './highlightService';
import { storyPosition, type StoryCursor } from './tray';

const StoryDialog = lazy(() => import('./StoryDialog'));

export default function StoryArchive({ viewer }: { viewer: string }) {
  const { user, canUsePrivateApi } = useAuth();
  const live = useStoryReader();
  const visible = useScreenVisible();
  if (!user || !canUsePrivateApi || !visible || live !== viewer || user.id !== viewer) return null;
  return (
    <Archive user={{ id: viewer, name: user.name, username: user.username, avatar: user.avatar }} />
  );
}

function Archive({ user }: { user: PostUser }) {
  const query = useStoryArchive(user.id);
  const items = query.data ?? [];
  const [cursor, select] = useState<StoryCursor | null>(null);
  const position = storyPosition(
    [{ user, items, isOwn: true, allSeen: true, closeFriends: false }],
    cursor,
  );
  return (
    <>
      <ArchiveGrid query={query} onSelect={(item) => select({ author: user.id, item: item.id })} />
      {position && (
        <Suspense fallback={null}>
          <StoryDialog archive position={position} select={select} />
        </Suspense>
      )}
    </>
  );
}

export function ArchivePicker({ viewer, ...props }: PickerProps & { viewer: string }) {
  return <ArchiveGrid query={useStoryArchive(viewer)} {...props} />;
}
