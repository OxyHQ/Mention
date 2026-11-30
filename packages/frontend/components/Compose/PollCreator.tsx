import { tokens } from '@oxy.so/bloom/styles';
import React, { useRef } from 'react';
import { StyleSheet, type StyleProp, type ViewStyle, type TextInputInstance } from 'react-native';
import { useTheme } from '@oxy.so/bloom/theme';
import { Card } from '@oxy.so/bloom/card';
import { InputGroup, InputGroupAddon } from '@oxy.so/bloom/input-group';
import { Textarea } from '@oxy.so/bloom/textarea';
import { useTranslation } from 'react-i18next';
import { SegmentedControlItemText } from '@oxy.so/bloom/segmented-control';
import { DEFAULT_POLL_DURATION_DAYS, POLL_DURATION_CHOICES_DAYS } from '@/utils/composeContent';
import { RiAddLine } from '@oxy.so/bloom/icons/RiAddLine';
import { RiBarChartHorizontalLine } from '@oxy.so/bloom/icons/RiBarChartHorizontalLine';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';

import { Embed, HStack, Icon, RawText, VStack, toElement } from '@oxy.so/bloom-language';
import { Option, Segmented, TextField } from '@oxy.so/bloom-language/inputs';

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
      {toElement(HStack(HStack(Icon(RiBarChartHorizontalLine).size('18').foreground('primary'), RawText(t('compose.poll.create')).font('md').weight('bold').foreground('foreground')).align('center').spacing('6'), VStack(Icon(RiCloseLine).size('18').foreground('muted')).padding('all', 'xs').onPress(onRemove).hitSlop('md').pressFade()).justify('between').align('center').margin('bottom', '10'))}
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
      {toElement(VStack(Embed(pollOptions.map((option, index) => (
        <InputGroup key={index}>
          <InputGroupAddon>
            {toElement(VStack(RawText(index + 1).font('xs').leading('16px').weight('bold').foreground('muted')).frame({ width: '2xl', height: '2xl' }).background('mutedFill').corner('infinite').align('center').justify('center'))}
          </InputGroupAddon>
          {toElement(TextField([option, (value) => onOptionChange(index, value)], t(`Option ${index + 1}`)).maxLength(50))}
          {pollOptions.length > 2 && (
            <InputGroupAddon>
              {toElement(VStack(Icon(RiCloseLine).size('sm').foreground('muted')).padding('all', 'xs').onPress(() => onRemoveOption(index)).hitSlop('md').role('button').label(t('common.remove', { defaultValue: 'Remove' })).pressFade())}
            </InputGroupAddon>
          )}
        </InputGroup>
      )))).margin('bottom', 'sm').spacing('sm'))}
      {pollOptions.length < 4 && (
        toElement(HStack(VStack(Icon(RiAddLine).size('sm').foreground('primary')).frame({ width: '2xl', height: '2xl' }).background('mutedFill').corner('infinite').align('center').justify('center'), RawText(t('compose.poll.addOption')).font('14').leading('20px').weight('semibold').foreground('primary')).padding('vertical', '10').padding('horizontal', 'md').borderStyle('dashed').border('border', '1.5').corner('10').align('center').spacing('sm').margin('bottom', '6').onPress(onAddOption).pressFade('70'))
      )}
      {toElement(VStack(RawText(t('compose.poll.duration')).font('xs').leading('16px').weight('semibold').foreground('muted'), Segmented([String(durationDays), (value) => onDurationChange(Number(value))], durations.map((days) => Option(String(days), t('compose.poll.days', { count: days })))).label(t('compose.poll.duration')).size('sm')).margin('vertical', 'sm').spacing('6'))}
      {toElement(RawText(pollOptions.length === 2 ? t('compose.poll.addMoreOptions') : t('compose.poll.minOptions')).margin('top', '2xs').margin('left', '2xs').font('11').foreground('textTertiary'))}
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
