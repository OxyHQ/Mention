import type { ReactNode } from 'react';
import { View } from 'react-native';
import { SensitiveMediaCover } from '@/components/common/SensitiveMediaCover';
import { revealMedia, useMediaConcealed } from '@/stores/readerStateStore';
import { postContentWarning, type WarnablePost } from '@/utils/postWarning';

/** Above the reel's tap layer (2), below its author and action overlay (5). */
const COVER_LAYER = { zIndex: 3 } as const;

/**
 * A reel slide's video behind the post's warning. While it is closed the
 * children are NOT mounted: no poster is requested, no player is built and
 * nothing can be heard. The reveal is the reader's own, shared with the feed
 * (`readerStateStore`), so a video opened there arrives here open.
 */
export function ReelMediaGate({
  post,
  mediaKey,
  children,
}: {
  post: WarnablePost & { id: string };
  mediaKey: string;
  children: ReactNode;
}) {
  const concealed = useMediaConcealed(post, mediaKey);
  if (!concealed) return children;
  return (
    <View className="absolute inset-0 bg-black" style={COVER_LAYER}>
      <SensitiveMediaCover
        warning={postContentWarning(post)}
        onReveal={() => revealMedia(post.id, mediaKey)}
      />
    </View>
  );
}
