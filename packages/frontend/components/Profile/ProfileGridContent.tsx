import type { ComponentProps } from 'react';
import MediaGrid from './MediaGrid';
import VideosGrid from './VideosGrid';

// Share the virtual list and poster helpers between the three media tabs.
type Props = ComponentProps<typeof MediaGrid> & { tab: 'media' | 'watch' | 'clips' };

export default function ProfileGridContent({ tab, ...props }: Props) {
  return tab === 'media' ? <MediaGrid {...props} /> : <VideosGrid {...props} tab={tab} />;
}
