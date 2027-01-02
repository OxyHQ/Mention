import type { GemieAvatarIcon } from '@gemies/sdk/avatar';
import { lazy, Suspense } from 'react';
import { View } from 'react-native';

// Oxy receives this element at startup. Only Help and the Watch action render it.
// Share one import so neither route pulls the character renderer into the shell.
const Avatar = lazy(() =>
  import('@gemies/sdk/avatar').then(({ GemieAvatarIcon }) => ({ default: GemieAvatarIcon })),
);

export const LazyGemieAvatarIcon: typeof GemieAvatarIcon = (props) => {
  const size = props.width ?? props.height ?? 20;
  return (
    <Suspense fallback={<View style={{ width: size, height: size }} />}>
      <Avatar {...props} />
    </Suspense>
  );
};
