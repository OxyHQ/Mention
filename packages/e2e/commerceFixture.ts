import type { BrowserContext } from '@playwright/test';
import { PROFILE_HANDLE } from './environment';

/** Public profile geometry for synthetic commerce tests; no live identity or feed reads. */
export async function installCommerceProfile(context: BrowserContext) {
  const profile = {
    id: '019e23ee-2d68-7000-8001-000000000079',
    username: PROFILE_HANDLE,
    kind: 'personal',
    name: { displayName: 'Commerce profile fixture' },
    bio: 'Synthetic storefront profile',
  };
  await context.route(`https://api.oxy.so/profiles/username/${PROFILE_HANDLE}**`, (route) =>
    route.fulfill({ json: profile }),
  );
  await context.route('**/profile/by-handle?**', (route) =>
    route.fulfill({ json: { profile: profile } }),
  );
  await context.route('**/feed/mtn?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false } }),
  );
}
