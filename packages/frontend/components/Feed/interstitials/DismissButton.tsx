import { tokens } from '@oxy.so/bloom/styles';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@oxy.so/bloom/theme';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { cn } from '@/lib/utils';
import { Icon, toElement } from '@oxy.so/bloom-language';

import { VStack } from '@oxy.so/bloom-language';

interface DismissButtonProps {
  onPress: () => void;
  /** Accessible name — what this dismisses ("Dismiss @nate"), not just "Dismiss". */
  accessibilityLabel: string;
  /** Lift the button over a card it overlays (the starter-pack card has no slot). */
  overlay?: boolean;
}

/**
 * The X on a suggestion. Dismissal is in-memory for the life of the feed — a
 * refresh brings the suggestion back — so this never talks to the backend; the
 * band that owns it holds the dismissed ids.
 *
 * A TouchableOpacity (not a Bloom `Button`) on purpose: some of these sit INSIDE
 * a pressable card, and only RN's responder system lets the inner control win
 * the press. A real DOM button would bubble its click and navigate away.
 */
export function DismissButton({
  onPress,
  accessibilityLabel,
  overlay = false,
}: DismissButtonProps) {
  const { colors } = useTheme();
  const { t } = useTranslation();

  return toElement(VStack(Icon(RiCloseLine).size('14').foreground('muted')).frame({ height: '2xl', width: '2xl' }).corner('infinite').align('center').justify('center').when(Boolean(overlay), (v) => v.background('background/80').zIndex('floating').position({ right: 'sm', top: 'sm' })).onPress(onPress).hitSlop('md').role('button').label(accessibilityLabel).hint(t('feed.interstitial.dismissHint')).pressFade('60'));
}
