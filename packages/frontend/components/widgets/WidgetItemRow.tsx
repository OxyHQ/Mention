import type { ReactNode } from 'react';
import { TouchableOpacity, View } from 'react-native';
import { WidgetItemMenu, type WidgetItemMenuActions } from './WidgetItemMenu';

interface WidgetItemRowProps {
  children: ReactNode;
  label: string;
  onPress: () => void;
  actions?: WidgetItemMenuActions;
  showBorder?: boolean;
  large?: boolean;
}

/** The row and its options have independent focus and activation targets. */
export function WidgetItemRow({
  children,
  label,
  onPress,
  actions,
  showBorder,
  large,
}: WidgetItemRowProps) {
  return (
    <View className={`flex-row items-center ${showBorder ? 'border-b-[0.5px] border-border' : ''}`}>
      <TouchableOpacity
        className={`flex-1 flex-row items-center web:cursor-pointer ${large ? 'py-3' : 'py-1.5'}`}
        onPress={onPress}
        accessibilityRole="button"
        activeOpacity={0.7}
      >
        {children}
      </TouchableOpacity>
      {actions ? <WidgetItemMenu label={label} {...actions} /> : null}
    </View>
  );
}
