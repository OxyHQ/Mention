/**
 * The app's react-query client, installed into Bloom's keyed-query cache
 * (`QueryCache.shared`, bloom-data's `queryCache.install`) by the provider that
 * hands it out, as the app installs its one client at startup during the port.
 * A `.bloom` view's `@Query`/`Mutation` and the TS `useQuery`s of one key then
 * share its value, and a suite that reads its client's cache (`getQueryData`,
 * `getQueryCache().getAll()`) sees what the language's readers fetched.
 *
 * A suite that renders under a new client gets an empty Bloom cache too, as it
 * gets an empty react-query cache: Bloom's cache is one per module registry,
 * so without this a value fetched in one test would be fresh in the next.
 *
 * A suite that never loads the language's query layer renders as it always did:
 * the provider installs nothing until bloom-data's `query.ts` has loaded.
 */
jest.mock(
  require('node:path').join(require.resolve('@oxy.so/bloom-data/package.json'), '../src/query.ts'),
  () => {
    const actual = jest.requireActual(
      require('node:path').join(require.resolve('@oxy.so/bloom-data/package.json'), '../src/query.ts'),
    );
    (globalThis as { mockBloomQueryCache?: unknown }).mockBloomQueryCache = actual.queryCache;
    return actual;
  },
);

jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual<typeof import('@tanstack/react-query')>('@tanstack/react-query');
  const React = jest.requireActual<typeof import('react')>('react');
  let installed: unknown;
  const QueryClientProvider = (props: React.ComponentProps<typeof actual.QueryClientProvider>) => {
    const cache = (globalThis as {
      mockBloomQueryCache?: { clear(): void; install(client: unknown): () => void };
    }).mockBloomQueryCache;
    if (cache && installed !== props.client) {
      cache.clear();
      cache.install(props.client);
      installed = props.client;
    }
    return React.createElement(actual.QueryClientProvider, props);
  };
  return { ...actual, QueryClientProvider };
});
