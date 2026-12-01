import type { HydratedPost } from '@mention/shared-types';
import type { User } from '@oxy.so/core';

/** Native documents carry no server bootstrap; see `documentBootstrap.web.ts`. */
export function bootstrapProfileFor(_handle: string): User | null {
  return null;
}

/** Native documents carry no server bootstrap; see `documentBootstrap.web.ts`. */
export function takeBootstrapPost(_id: string): HydratedPost | null {
  return null;
}
