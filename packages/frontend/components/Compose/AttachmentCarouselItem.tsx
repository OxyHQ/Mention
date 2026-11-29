import { tokens } from '@oxy.so/bloom/styles';
import type React from 'react';
import type { ReactNode } from 'react';
import { View, TouchableOpacity, type ViewStyle, type StyleProp } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { RiArrowLeftLine } from '@oxy.so/bloom/icons/RiArrowLeftLine';
import { RiArrowRightSLine } from '@oxy.so/bloom/icons/RiArrowRightSLine';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { cn } from '@/lib/utils';

import { Embed, HStack, Icon, VStack, toElement } from '@oxy.so/bloom-language';

interface AttachmentCarouselItemProps {
  attachmentKey: string;
  index: number;
  total: number;
  onMove: (key: string, direction: 'left' | 'right') => void;
  onRemove: () => void;
  wrapperStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
}

const AttachmentCarouselItem: React.FC<AttachmentCarouselItemProps> = ({
  attachmentKey,
  index,
  total,
  onMove,
  onRemove,
  wrapperStyle,
  children,
}) => {
  const { colors } = useTheme();
  const canMoveLeft = index > 0;
  const canMoveRight = index < total - 1;

  return (
    <View style={wrapperStyle}>
      {total > 1 ? (
        toElement(HStack(Embed(<TouchableOpacity
          onPress={() => onMove(attachmentKey, 'left')}
          disabled={!canMoveLeft}
          className={cn('rounded-full p-1.5 bg-background', !canMoveLeft && 'opacity-40')}
        >
          {toElement(Icon(RiArrowLeftLine).size('14').foreground('muted'))}
        </TouchableOpacity>), Embed(<TouchableOpacity
          onPress={() => onMove(attachmentKey, 'right')}
          disabled={!canMoveRight}
          className={cn('rounded-full p-1.5 bg-background', !canMoveRight && 'opacity-40')}
        >
          {toElement(Icon(RiArrowRightSLine).size('14').foreground('muted'))}
        </TouchableOpacity>)).justify('between').align('center').zIndex('2').position({ left: 'sm', right: 'sm', bottom: 'sm' }).when('native', (v) => v.allowsHitTesting('children')))
      ) : null}
      {children}
      {toElement(VStack(Icon(RiCloseLine).size('sm').foreground('foreground')).padding('all', '6').background('background').corner('infinite').position({ top: 'sm', right: 'sm' }).onPress((e) => {
        e.stopPropagation();
        onRemove();
      }).hitSlop('sm').pressFade())}
    </View>
  );
};

export default AttachmentCarouselItem;
