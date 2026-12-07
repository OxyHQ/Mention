// Native bundles have no async chunks, so a lazy boundary would only add a
// fallback frame: native imports the picker directly, as before
// LazyTopicPicker.web.tsx.
import { toElement } from '@oxy.so/bloom-language/core';
import { TopicPicker as TopicPickerView, type TopicPickerProps } from './TopicPicker.bloom';

/** The picker, a Bloom view, as the React component the screens' import draws. */
export function TopicPicker(props: TopicPickerProps) {
  return toElement(TopicPickerView(props));
}
