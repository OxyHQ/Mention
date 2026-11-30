import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { Button as LButton, Icon, toElement } from '@oxy.so/bloom-language';

interface NoteSheetHeaderProps {
  title?: string;
  onClose: () => void;
}

/** The close-and-title row every community-note sheet opens with. */
export function NoteSheetHeader({ title, onClose }: NoteSheetHeaderProps) {
  const { t } = useTranslation();
  return (
    <View className="min-h-[52px] flex-row items-center px-3 py-2">
      {toElement(LButton(Icon(RiCloseLine)).shape('circle').style('subtle').tint('neutral').label(t('common.close', { defaultValue: 'Close' })).onPress(onClose).zIndex('floating'))}
      {title ? (
        <Text
          className="text-foreground pointer-events-none absolute inset-x-0 text-center text-[17px] font-bold"
          numberOfLines={1}
        >
          {title}
        </Text>
      ) : null}
    </View>
  );
}
