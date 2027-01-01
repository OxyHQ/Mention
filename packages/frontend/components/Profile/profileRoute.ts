import type { Href } from '@/lib/navigation/router';
import { getNormalizedUserHandle, type AccountKind, type UserHandleInput } from '@oxy.so/core';

/** The profile URL identifies an account. Kind and design only affect the page. */
export function profileBasePath(handle: string): Href {
  return `/@${handle}`;
}

export interface ProfileLinkTarget extends UserHandleInput {
  kind?: AccountKind;
}

/** Do not link unresolved handles. Keep a federated account's full instance. */
export function profileHrefForUser(
  user: ProfileLinkTarget | null | undefined,
  subpath?: string,
): Href | null {
  const handle = getNormalizedUserHandle(user);
  if (!handle) return null;
  return subpath ? `/@${handle}/${subpath}` : profileBasePath(handle);
}
