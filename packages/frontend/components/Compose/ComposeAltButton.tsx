import { tokens } from '@oxy.so/bloom/styles';
import type React from 'react';
import { TouchableOpacity } from 'react-native';
import { RiCheckLine } from '@oxy.so/bloom/icons/RiCheckLine';
import { cn } from '@/lib/utils';

import { Icon, RawText, defineTokens, toElement } from '@oxy.so/bloom-language';
const appColors = defineTokens({ color: { hexffffff: '#ffffff' } });

interface ComposeAltButtonProps {
  /** Whether an alt description has already been entered for this image. */
  hasAlt: boolean;
  /**
   * Lift the pill above the bottom reorder controls, which occupy the bottom
   * corners whenever more than one attachment is present.
   */
  raised?: boolean;
  onPress: () => void;
}

/**
 * Bluesky-style "ALT" pill overlaid on a composer image thumbnail. Tapping it
 * opens the alt-text input sheet. Renders a filled (primary) state once the
 * user has described the image.
 */
export const ComposeAltButton: React.FC<ComposeAltButtonProps> = ({ hasAlt, raised, onPress }) => (
  <TouchableOpacity
    onPress={onPress}
    className={cn(
      'absolute left-2 z-[3] flex-row items-center gap-0.5 rounded px-1.5 py-0.5',
      raised ? 'bottom-12' : 'bottom-2',
      hasAlt ? 'bg-primary' : 'bg-black/60',
    )}
    hitSlop={tokens.hitSlop.sm}
    accessibilityRole="button"
  >
    {hasAlt ? toElement(Icon(RiCheckLine).size('11').foreground(appColors.color.hexffffff)) : null}
    {toElement(RawText('ALT').foreground('white').font('11').weight('bold'))}
  </TouchableOpacity>
);

export default ComposeAltButton;
