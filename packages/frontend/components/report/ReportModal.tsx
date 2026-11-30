import type React from 'react';
import { useState } from 'react';
import { View, Text, TouchableOpacity, ScrollView } from 'react-native';
import { Textarea } from '@oxy.so/bloom/textarea';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { REPORT_CATEGORIES } from '@/services/reportService';

import { Divider as LDivider, Embed, HStack, Icon, RawText, VStack, toElement } from '@oxy.so/bloom-language';
import { Checkbox as LCheckbox, Field as LField } from '@oxy.so/bloom-language/inputs';

interface ReportModalProps {
  visible: boolean;
  onClose: () => void;
  onSubmit: (categories: string[], details?: string) => void;
}

export const ReportModal: React.FC<ReportModalProps> = ({ visible, onClose, onSubmit }) => {
  const theme = useTheme();
  const { t } = useTranslation();
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [details, setDetails] = useState('');

  if (!visible) return null;

  const toggleCategory = (categoryId: string) => {
    setSelectedCategories((prev) =>
      prev.includes(categoryId) ? prev.filter((id) => id !== categoryId) : [...prev, categoryId],
    );
  };

  const handleSubmit = () => {
    if (selectedCategories.length === 0) {
      return;
    }
    onSubmit(selectedCategories, details || undefined);
    setSelectedCategories([]);
    setDetails('');
    onClose();
  };

  const handleCancel = () => {
    setSelectedCategories([]);
    setDetails('');
    onClose();
  };

  return toElement(VStack(/* Header */ HStack(VStack(Icon(RiCloseLine).size('md').foreground('foreground')).padding('all', 'sm').zIndex('floating').role('button').label(t('common.close', { defaultValue: 'Close' })).onPress(handleCancel).pressFade('70'), Embed(<Text
    className="text-foreground text-lg font-bold absolute left-0 right-0 text-center"
    style={{ pointerEvents: 'none' }}
  >
    Report Post
  </Text>), VStack().frame({ width: '36' }).margin('left', 'auto')).padding('horizontal', 'lg').padding('vertical', 'md').frame({ minHeight: '56' }).align('center'), LDivider(), /* Content */ Embed(<ScrollView className="px-4 pt-4 pb-2">
    {toElement(RawText('Select at least one reason for reporting:').foreground('muted').font('md').margin('bottom', 'lg').leading('20px'))}

    {/* Categories */}
    {toElement(VStack(Embed(REPORT_CATEGORIES.map((category) => {
      const isSelected = selectedCategories.includes(category.id);
      return (
        // The selected tint is `bg-primary/10`, never
        // `theme.colors.primary + '20'`: the token is an
        // `rgb(...)` string, so a hex-alpha suffix makes a
        // malformed colour react-native-web reads as fully
        // opaque primary — a solid card behind the label.
        <View
          key={category.id}
          className={`py-3.5 px-4 rounded-xl ${isSelected ? 'bg-primary/10' : 'bg-card'}`}
          style={{
            borderColor: isSelected ? theme.colors.primary : theme.colors.border,
            borderWidth: 1.5,
          }}
        >
          {toElement(LCheckbox([isSelected, () => toggleCategory(category.id)], category.label))}
        </View>
      );
    }))).spacing('sm').margin('bottom', '2xl'))}

    {/* Details Input */}
    {toElement(LField('Additional details (optional)', Embed(<Textarea
      placeholder={t('report.contextPlaceholder')}
      value={details}
      onChangeText={setDetails}
      rows={5}
      autoResize
      maxRows={7}
      maxLength={500}
      showCount
    />)).margin('bottom', 'lg'))}
  </ScrollView>), /* Action Buttons */ LDivider(), Embed(<View className="flex-row gap-3 px-4 py-4 pb-5">
    <TouchableOpacity
      className="flex-1 items-center justify-center rounded-xl border border-border bg-card"
      style={{ paddingVertical: 14, minHeight: 50 }}
      accessibilityRole="button"
      onPress={handleCancel}
      activeOpacity={0.7}
    >
      {toElement(RawText('Cancel').foreground('foreground').font('16').leading('normal').weight('semibold'))}
    </TouchableOpacity>

    <TouchableOpacity
      className="flex-1 items-center justify-center rounded-xl"
      style={{
        paddingVertical: 14,
        minHeight: 50,
        backgroundColor:
          selectedCategories.length > 0 ? theme.colors.error : theme.colors.border,
      }}
      accessibilityRole="button"
      accessibilityState={{ disabled: selectedCategories.length === 0 }}
      onPress={handleSubmit}
      disabled={selectedCategories.length === 0}
      activeOpacity={0.7}
    >
      <Text
        className="text-base font-semibold"
        style={{
          color: selectedCategories.length > 0 ? '#FFFFFF' : theme.colors.textSecondary,
        }}
      >
        Submit Report
      </Text>
    </TouchableOpacity>
  </View>)).frame({ maxHeight: '90%' }).background('background').corner('2xl', 'top'));
};

export default ReportModal;
