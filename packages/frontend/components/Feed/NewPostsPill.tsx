import { RiArrowUpLine } from '@oxy.so/bloom/icons/RiArrowUpLine';
import { useTranslation } from 'react-i18next';

import { Button as LButton, Icon, Text, VStack, toElement } from '@oxy.so/bloom-language';

/**
 * "N new posts", floating at the head of a timeline. The feed positions it; the
 * wrapper lets touches through everywhere but the button.
 */
export function NewPostsPill({
  count,
  overflow,
  onPress,
}: {
  count: number;
  overflow: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return toElement(VStack(LButton(Icon(RiArrowUpLine), Text(overflow ? t('feed.newPostsOverflow', { count }) : t('feed.newPosts', { count }))).size('sm').tint('accent').onPress(onPress)).align('center').allowsHitTesting('children').liveRegion('polite'));
}
