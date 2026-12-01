import type { ComponentType } from 'react';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// A compile-time boundary: production must not ship developer fixtures or their assets.
const Playground: ComponentType | null = __DEV__
  ? (props: object) =>
      toElement(
        require('../../components/payments/CheckoutPlaygroundScreen.bloom').CheckoutPlayground(
          props as never,
        ),
      )
  : null;

export default function CheckoutPlaygroundRoute() {
  return Playground ? <Playground /> : <Text>Not available</Text>;
}
