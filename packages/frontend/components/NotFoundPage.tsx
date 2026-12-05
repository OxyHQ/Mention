import { toElement } from '@oxy.so/bloom-language/core';
import { NotFoundScreen } from './NotFoundScreen.bloom';

export function NotFoundPage() {
  return toElement(NotFoundScreen());
}
