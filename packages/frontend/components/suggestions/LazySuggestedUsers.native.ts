// Native bundles have no async chunks, so the boundary in LazySuggestedUsers.tsx
// would buy nothing there; native imports SuggestedUsers directly, as it did
// before that boundary. (On native, `import()` runs inside render through
// Expo's asyncRequire, and a release build's one threw there: see
// utils/videoPlaybackSessionLoader.native.ts.)
import { toElement } from '@oxy.so/bloom-language/core';
import { SuggestedUsers as SuggestedUsersView } from './SuggestedUsers.bloom';

/** The Bloom view, as the React component the profile, channel and pokes screens draw. */
export const SuggestedUsers = (props: NonNullable<Parameters<typeof SuggestedUsersView>[0]>) =>
  toElement(SuggestedUsersView(props));
