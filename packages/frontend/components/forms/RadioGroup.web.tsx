import type { RadioGroupProps } from '@oxy.so/bloom/radio';
import { choices } from './formChunks.web';

export function RadioGroup<Value extends string>(props: RadioGroupProps<Value>) {
  const { RadioGroup } = choices.useFields();
  return <RadioGroup {...props} />;
}
