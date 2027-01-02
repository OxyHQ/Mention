import { memo, type ReactNode } from 'react';
import { VideoPlaybackProvider } from '@oxy.so/bloom/video-playback';
import { playbackSession } from '@/lib/playbackSession';
import { MentionNavigation } from '@/components/navigation/MentionNavigation';
import { useAgeProtections } from '@/hooks/useAgeProtections';
import { CommunityNoteProvider } from './CommunityNoteProvider';
import { PostingAccessProvider } from './PostingAccessProvider';

/**
 * App-shell contexts owned by Mention. Everything Bloom owns — theme, haptics,
 * image resolution, scroll restoration, the navigation chrome and its minimize
 * on scroll — comes from the single `<BloomProvider>` in
 * `app/_layout.tsx`, which sits above this whole tree.
 */
export const AppShellProviders = memo(function AppShellProviders({
  children,
}: {
  children: ReactNode;
}) {
  // A minor's account never autoplays (oxy ADR 0068): video and animated media
  // start when the person plays them. `undefined` leaves it to the person's own
  // setting, so nobody else's choice is overridden.
  const { autoplay } = useAgeProtections();
  // One playback authority for the whole app: only a visible, focused,
  // foregrounded player may play, and only one may be audible.
  return (
    <VideoPlaybackProvider
      session={playbackSession}
      autoplay={autoplay === 'never' ? false : undefined}
    >
      {/* Navigation, sheets and feed rows share one standing query per viewer. */}
      <PostingAccessProvider>
        <MentionNavigation>
          <CommunityNoteProvider>{children}</CommunityNoteProvider>
        </MentionNavigation>
      </PostingAccessProvider>
    </VideoPlaybackProvider>
  );
});
