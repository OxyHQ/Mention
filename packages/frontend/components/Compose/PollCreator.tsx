import { tokens } from '@oxy.so/bloom/styles';
import React, { useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  type StyleProp,
  type ViewStyle,
  type TextInputInstance,
} from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { Card } from '@oxy.so/bloom/card';
import { InputGroup, InputGroupAddon } from '@/components/common/LazyInputGroup';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { Textarea } from '@oxy.so/bloom/textarea';
import { useTranslation } from 'react-i18next';
import {
  SegmentedControl,
  SegmentedControlItem,
  SegmentedControlItemText,
} from '@oxy.so/bloom/segmented-control';
import { DEFAULT_POLL_DURATION_DAYS, POLL_DURATION_CHOICES_DAYS } from '@/utils/composeContent';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiBarChartHorizontalLine } from '@oxy.so/bloom/icons/RiBarChartHorizontalLine';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';

interface PollCreatorProps {
  pollTitle: string;
  pollOptions: string[];
  onTitleChange: (title: string) => void;
  /** Absent means the default length. */
  durationDays?: number;
  onDurationChange: (days: number) => void;
  onOptionChange: (index: number, value: string) => void;
  onAddOption: () => void;
  onRemoveOption: (index: number) => void;
  onRemove: () => void;
  style?: StyleProp<ViewStyle>;
  autoFocus?: boolean;
}

export const PollCreator: React.FC<PollCreatorProps> = ({
  pollTitle,
  pollOptions,
  onTitleChange,
  durationDays = DEFAULT_POLL_DURATION_DAYS,
  onDurationChange,
  onOptionChange,
  onAddOption,
  onRemoveOption,
  onRemove,
  style,
  autoFocus = false,
}) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const pollTitleInputRef = useRef<TextInputInstance | null>(null);
  // A length that came from a compose link stays selectable beside the offered ones.
  const durations = POLL_DURATION_CHOICES_DAYS.includes(durationDays)
    ? POLL_DURATION_CHOICES_DAYS
    : [...POLL_DURATION_CHOICES_DAYS, durationDays].sort((a, b) => a - b);

  React.useEffect(() => {
    if (autoFocus) {
      setTimeout(() => {
        pollTitleInputRef.current?.focus();
      }, 50);
    }
  }, [autoFocus]);

  return (
    <Card border="thin" radius="radius-12" style={[styles.pollCreator, style]}>
      <View className="flex-row justify-between items-center mb-2.5">
        <View className="flex-row items-center gap-1.5">
          <RiBarChartHorizontalLine width={18} height={18} fill={theme.colors.primary} />
          <Text className="text-[15px] font-bold text-foreground">{t('compose.poll.create')}</Text>
        </View>
        <TouchableOpacity onPress={onRemove} className="p-1" hitSlop={tokens.hitSlop.md}>
          <RiCloseLine width={18} height={18} fill={theme.colors.textSecondary} />
        </TouchableOpacity>
      </View>

      <Textarea
        inputRef={pollTitleInputRef}
        accessibilityLabel={t('compose.poll.question')}
        placeholder={t('compose.poll.question')}
        value={pollTitle}
        onChangeText={onTitleChange}
        maxLength={200}
        showCount
        rows={1}
        autoResize
        maxRows={4}
        style={{ marginBottom: 10 }}
      />

      <View className="mb-2 gap-2">
        {pollOptions.map((option, index) => (
          <InputGroup key={index}>
            <InputGroupAddon>
              <View className="w-6 h-6 rounded-full items-center justify-center bg-muted">
                <Text className="text-xs font-bold text-muted-foreground">{index + 1}</Text>
              </View>
            </InputGroupAddon>
            <TextFieldInput
              label={t(`Option ${index + 1}`)}
              value={option}
              onChangeText={(value) => onOptionChange(index, value)}
              maxLength={50}
            />
            {pollOptions.length > 2 && (
              <InputGroupAddon>
                <TouchableOpacity
                  onPress={() => onRemoveOption(index)}
                  className="p-1"
                  hitSlop={tokens.hitSlop.md}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.remove', { defaultValue: 'Remove' })}
                >
                  <RiCloseLine width={16} height={16} fill={theme.colors.textSecondary} />
                </TouchableOpacity>
              </InputGroupAddon>
            )}
          </InputGroup>
        ))}
      </View>

      {pollOptions.length < 4 && (
        <TouchableOpacity
          className="flex-row items-center gap-2 py-2.5 px-3 rounded-[10px] border-[1.5px] border-dashed border-border mb-1.5"
          onPress={onAddOption}
          activeOpacity={0.7}
        >
          <View className="w-6 h-6 rounded-full items-center justify-center bg-muted">
            <RiAddLine width={16} height={16} fill={theme.colors.primary} />
          </View>
          <Text className="text-sm font-semibold text-primary">{t('compose.poll.addOption')}</Text>
        </TouchableOpacity>
      )}

      <View className="my-2 gap-1.5">
        <Text className="text-xs font-semibold text-muted-foreground">
          {t('compose.poll.duration')}
        </Text>
        <SegmentedControl
          label={t('compose.poll.duration')}
          type="radio"
          size="sm"
          value={String(durationDays)}
          onValueChange={(value) => onDurationChange(Number(value))}
        >
          {durations.map((days) => (
            <SegmentedControlItem key={days} value={String(days)}>
              <SegmentedControlItemText>
                {t('compose.poll.days', { count: days })}
              </SegmentedControlItemText>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </View>

      <Text style={{ fontSize: 11, marginTop: 2, marginLeft: 2, color: theme.colors.textTertiary }}>
        {pollOptions.length === 2 ? t('compose.poll.addMoreOptions') : t('compose.poll.minOptions')}
      </Text>
    </Card>
  );
};

const styles = StyleSheet.create({
  pollCreator: {
    padding: 12,
    marginTop: 12,
    marginRight: 12,
  },
});
