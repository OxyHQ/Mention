import type { AvatarIdentitySummary } from '@mention/shared-types';
import { lazy, Suspense, type ReactNode } from 'react';
import { View } from 'react-native';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { useFeedCardStyles } from './discovery/cardLayout';

export interface FeedCardData {
  id: string;
  uri?: string;
  displayName: string;
  description?: string;
  avatar?: string | null;
  creator?: {
    username: string;
    displayName?: string;
    avatar?: string;
    kind?: AvatarIdentitySummary['kind'];
    character?: AvatarIdentitySummary['character'];
    color?: AvatarIdentitySummary['color'];
  };
  likeCount?: number;
  memberCount?: number;
  subscriberCount?: number;
  topicCount?: number;
  memberAvatars?: string[];
  memberProfiles?: AvatarIdentitySummary[];
}

export type FeedCardVariant = 'card' | 'row';

export interface FeedCardProps {
  feed: FeedCardData;
  onPress?: () => void;
  headerRight?: ReactNode;
  showDescription?: boolean;
  showLikes?: boolean;
  variant?: FeedCardVariant;
}

// Search, profile and recommendations share one chunk. Keep the placeholder
// in the entry so waiting for code and waiting for data look the same.
const Content = lazy(() => import('./discovery/FeedCardContent'));

export function FeedCard(props: FeedCardProps) {
  return (
    <Suspense fallback={<FeedCardSkeleton variant={props.variant} />}>
      <Content {...props} />
    </Suspense>
  );
}

/**
 * Skeleton placeholder matching FeedCard layout.
 * Shows grey boxes for avatar, title, byline, and description.
 *
 * Bloom's Skeleton primitives take `style` (not `className`), so the shimmer
 * geometry stays as plain style objects here.
 */
export function FeedCardSkeleton({ variant = 'card' }: Pick<FeedCardProps, 'variant'>) {
  const outerStyles = useFeedCardStyles();
  return (
    <View style={outerStyles[variant]}>
      <Skeleton.Row style={{ alignItems: 'center', gap: 12 }}>
        <Skeleton.Circle size={36} />
        <Skeleton.Col style={{ flex: 1, gap: 6 }}>
          <Skeleton.Text style={{ width: 140, fontSize: 14 }} />
          <Skeleton.Text style={{ width: 100, fontSize: 13 }} />
        </Skeleton.Col>
      </Skeleton.Row>
      <Skeleton.Box width="80%" height={14} />
    </View>
  );
}
