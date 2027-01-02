import { Text, View } from 'react-native';
import { RiRocket2Line } from '@oxy.so/bloom/icons/RiRocket2Line';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { boostDisclosure, type BoostablePost } from './boostBalance';

const ICON_SIZE = 14;

interface BoostAmountProps {
  post: BoostablePost | null | undefined;
  /** Drawn over a picture: white on a dark chip, as the other marks there. */
  onImage?: boolean;
  className?: string;
}

/**
 * The Boost button's rocket and amount, without the button: the paid disclosure of a
 * boosted post on a compact card, which has no action bar and is itself the link to
 * the post. Draws nothing on a post no Boost is funding.
 *
 * A card with an `accessibilityLabel` of its own hides this one from a screen reader,
 * so it adds `boostDisclosure().label` to it.
 */
export function BoostAmount(props: BoostAmountProps) {
  // Nearly every card: the theme and the language are read only for a boosted post.
  return props.post?.paidPromotion ? <FundedBoostAmount {...props} /> : null;
}

function FundedBoostAmount({ post, onImage = false, className = '' }: BoostAmountProps) {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const boost = boostDisclosure(post, t, i18n.language);
  if (!boost) return null;
  return (
    <View
      role="img"
      accessibilityLabel={boost.label}
      testID="boost-amount"
      pointerEvents="none"
      className={`shrink-0 flex-row items-center gap-0.5 self-start ${onImage ? 'rounded bg-black/60 px-1 py-0.5' : ''} ${className}`}
    >
      <RiRocket2Line
        width={ICON_SIZE}
        height={ICON_SIZE}
        fill={onImage ? 'white' : colors.textSecondary}
      />
      <Text
        numberOfLines={1}
        className={`text-xs font-semibold ${onImage ? 'text-white' : 'text-muted-foreground'}`}
      >
        {boost.amount}
      </Text>
    </View>
  );
}
