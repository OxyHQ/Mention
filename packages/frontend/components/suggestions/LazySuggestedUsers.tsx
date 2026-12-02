import { lazy, Suspense, useState } from 'react';
import { toElement } from '@oxy.so/bloom-language/core';
import type { SuggestedUsers as SuggestedUsersView } from './SuggestedUsers.bloom';

// Suggested people are drawn by screens in different async chunks (a profile,
// a channel, the pokes page), so a static import from each would make Metro
// share SuggestedUsers between them and hoist it, with its queries, into
// `__common`, which every page load downloads. They all go through this one
// boundary instead. SuggestedUsers draws nothing until its people arrive, so
// the fallback is nothing too; and a hidden one (`visible={false}`, a profile
// not followed yet) fetches no chunk until it is first shown, after which it
// stays mounted so its dismissals are kept.
const LoadedSuggestedUsers = lazy(() =>
  import('./SuggestedUsers.bloom').then((module) => ({
    default: (props: SuggestedUsersProps) => toElement(module.SuggestedUsers(props)),
  })),
);

type SuggestedUsersProps = NonNullable<Parameters<typeof SuggestedUsersView>[0]>;

export function SuggestedUsers(props: SuggestedUsersProps) {
  const visible = props.visible !== false;
  const [shown, setShown] = useState(visible);
  if (visible && !shown) setShown(true);
  if (!shown) return null;
  return (
    <Suspense fallback={null}>
      <LoadedSuggestedUsers {...props} />
    </Suspense>
  );
}
