import type { AvatarIdentitySummary } from '@mention/shared-types';
import { lazy, Suspense, type ReactNode } from 'react';
import { View, StyleSheet } from 'react-native';
import { Card } from '@oxy.so/bloom/card';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import type { StarterPackSummary } from '@/services/starterPacksService';
import { packStyles } from './discovery/cardLayout';

export interface StarterPackCardData {
  id: string;
  name: string;
  description?: string;
  creator?: {
    id?: string;
    username: string;
    displayName?: string;
    avatar?: string;
  };
  memberCount: number;
  useCount: number;
  /** Avatar URIs for the responsive avatar stack */
  memberAvatars?: string[];
  memberProfiles?: AvatarIdentitySummary[];
  /** Total member count for "+N" calculation (defaults to memberCount) */
  totalMembers?: number;
}

/** The stable id of a pack as the API returns it (`id`, or a legacy `_id`). */
export function starterPackId(pack: StarterPackSummary): string {
  return String(pack.id || pack._id || '');
}

/** What every list of packs hands {@link StarterPackCard}. */
export function starterPackCardData(pack: StarterPackSummary): StarterPackCardData {
  const memberCount = pack.memberCount ?? (pack.memberOxyUserIds ?? []).length;
  return {
    id: starterPackId(pack),
    name: pack.name || 'Untitled Pack',
    description: pack.description,
    creator: pack.creator,
    memberCount,
    useCount: pack.useCount ?? 0,
    memberAvatars: pack.memberAvatars ?? [],
    memberProfiles: pack.memberProfiles,
    totalMembers: memberCount,
  };
}

export interface StarterPackCardProps {
  pack: StarterPackCardData;
  onPress?: () => void;
  /** Hide description (compact variant for notifications) */
  noDescription?: boolean;
  /** An action drawn inside the card, under its stats (e.g. a Follow-all button). */
  footer?: ReactNode;
}

const Content = lazy(() => import('./discovery/StarterPackCardContent'));

export function StarterPackCard(props: StarterPackCardProps) {
  return (
    <Suspense fallback={<StarterPackCardSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}

/**
 * Skeleton placeholder matching StarterPackCard layout.
 */
export function StarterPackCardSkeleton() {
  return (
    <Card border="hairline" radius="radius-12" style={packStyles.outer} appearance="outline">
      {/* Skeleton avatar row */}
      <View style={styles.skeletonAvatarRow}>
        {Array.from({ length: 6 }).map((_, i) => (
          <View
            key={i}
            className="bg-input"
            style={[styles.skeletonCircle, { marginLeft: i > 0 ? -8 : 0, zIndex: 6 - i }]}
          />
        ))}
      </View>
      <Skeleton.Row style={{ gap: 12 }}>
        <Skeleton.Col style={{ gap: 6 }}>
          <Skeleton.Text style={{ width: 160, fontSize: 16 }} />
          <Skeleton.Text style={{ width: 120, fontSize: 14 }} />
        </Skeleton.Col>
      </Skeleton.Row>
      <Skeleton.Text style={{ width: '70%' as unknown as number, fontSize: 14 }} />
    </Card>
  );
}

const styles = StyleSheet.create({
  skeletonAvatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
  },
  skeletonCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
});
