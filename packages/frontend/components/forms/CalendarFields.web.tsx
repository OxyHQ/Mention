import type { DatePickerProps, TimeFieldProps } from '@oxy.so/bloom/date-picker';
import { calendar } from './formChunks.web';

export function DatePicker(props: DatePickerProps) {
  const { DatePicker } = calendar.useFields();
  return <DatePicker {...props} />;
}

export function TimeField(props: TimeFieldProps) {
  const { TimeField } = calendar.useFields();
  return <TimeField {...props} />;
}
