import { lazy, Suspense } from 'react';
import { View } from 'react-native';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import type { PodcastCardProps } from './PodcastCard';

// The feed and profiles are on the startup path. Defer provider icons and
// artwork extraction until a visible, resolved podcast actually needs them.
const Card = lazy(() =>
  import('./PodcastCard').then(({ PodcastCard }) => ({ default: PodcastCard })),
);

export function PodcastCard(props: PodcastCardProps) {
  const full = props.variant === 'full';
  return (
    <Suspense
      fallback={
        <View
          style={{
            width: props.width ?? (full || props.variant === 'video' ? '100%' : 320),
            marginBottom: full ? 12 : 0,
          }}
        >
          <Skeleton.Region>
            <Skeleton.Box
              width="100%"
              height={props.height ?? (full ? 80 : 200)}
              borderRadius={16}
            />
          </Skeleton.Region>
        </View>
      }
    >
      <Card {...props} />
    </Suspense>
  );
}
