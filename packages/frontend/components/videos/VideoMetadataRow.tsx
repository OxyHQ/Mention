import { Text, View } from 'react-native';
import { BoostAmount } from '@/components/Post/Boost/BoostAmount';
import type { BoostablePost } from '@/components/Post/Boost/boostBalance';

/**
 * The last line of a video card: its views and date, and the amount of the Boost
 * funding it. One line, whatever it holds, because the profile grid's cells have a
 * fixed height; the amount is the part that never gives way.
 */
export function VideoMetadataRow({
  post,
  metadata,
}: {
  post: BoostablePost | null | undefined;
  metadata?: string;
}) {
  if (!metadata && !post?.paidPromotion) return null;
  return (
    <View className="min-w-0 flex-row items-center gap-1.5">
      {metadata ? (
        <Text numberOfLines={1} className="shrink text-xs leading-4 text-muted-foreground">
          {metadata}
        </Text>
      ) : null}
      <BoostAmount post={post} />
    </View>
  );
}
