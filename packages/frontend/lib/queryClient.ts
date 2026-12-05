/**
 * Singleton QueryClient for Mention's own server reads.
 *
 * Exported as a module-level instance so non-React code (stores, socket
 * handlers, imperative invalidation) reaches the same cache the app's React
 * Query hooks consume. `components/providers/AppProviders.tsx` provides it and
 * `AccountSwitchReset` clears it when the viewer changes.
 *
 * People are not held here: the SDK keeps them per account in its `User`
 * entity, written through `lib/actorCache.ts`.
 *
 * It is also the cache of every `.bloom` `@Query`, `@PagedQuery` and
 * `Mutation`: `connectQueryClient` makes Bloom Data's query cache and this
 * client one cache. A key read by a TS `useQuery` and a `.bloom` `@Query` is
 * one request; `invalidateQueries`, `cancelQueries`, `setQueryData`, optimistic
 * updates and `clear()` reach both sides. The call loads nothing at boot: Bloom
 * Data installs the client when the first `.bloom` query loads.
 */

import { connectQueryClient } from '@oxy.so/bloom-data';
import { QueryClient } from '@tanstack/react-query';
import { QUERY_CLIENT_CONFIG } from '@/components/providers/constants';

export const queryClient = new QueryClient(QUERY_CLIENT_CONFIG);

connectQueryClient(queryClient);
