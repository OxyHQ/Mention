import { OxyServer } from '@oxy.so/core/server';
import { createAwsWorkloadCredentialProvider } from '@oxy.so/core/server/aws';
import { config } from '../config';
import { instrumentOxyEgress } from '../utils/oxyMetrics';

/** A workload client of this process. Provider resolution and attestation are lazy. */
function createWorkloadOxyClient(lane?: {
  maxConcurrentRequests?: number;
  requestQueueSize?: number;
  requestTimeout?: number;
}): OxyServer {
  const client = new OxyServer({
    baseURL: config.oxyApiUrl,
    applicationId: config.identity.serviceApplicationId,
    serviceIdentity: 'when-anonymous',
    // Every `middleware.auth()` / `service()` mount accepts service tokens
    // minted for Mention itself; named once here instead of at each mount.
    expectedAudience: `oxy-service:${config.identity.serviceApplicationId}`,
    workloadCredentials: createAwsWorkloadCredentialProvider(),
    ...lane,
  });
  instrumentOxyEgress(client);
  return client;
}

/** One workload client per process for everything but the lanes below. */
let runtimeOxyClient: OxyServer | undefined;
export function setRuntimeOxyClient(client: OxyServer): void {
  runtimeOxyClient = client;
}
export function getRuntimeOxyClient(): OxyServer {
  runtimeOxyClient ??= createWorkloadOxyClient();
  return runtimeOxyClient;
}

/**
 * The profile page's lane: the slots its Oxy profile reads may hold, and how
 * many may wait for one. The SDK's defaults, which that page used to get from
 * the process client: the crawler that page draws gets no fewer, and none of
 * Oxy's load is added by it.
 */
export const WEB_SHELL_PROFILE_LANE = { maxConcurrentRequests: 10, requestQueueSize: 100 } as const;

/**
 * The client the public profile page (`/@handle`) reads profiles
 * through, with its own request queue.
 *
 * On 2026-12-01 03:23Z a crawler asked for ~12,700 different federated profiles
 * in 100 s. Each was an Oxy read through the process client, whose queue (10 in
 * flight, 100 waiting) filled: 4,853 pages answered 503, and the same queue
 * refused the rest of Mention's Oxy calls meanwhile (post pages, hydration,
 * media). A queue of its own keeps a crawl of profile pages to that page.
 */
let webShellProfileOxyClient: OxyServer | undefined;
export function getWebShellProfileOxyClient(): OxyServer {
  webShellProfileOxyClient ??= createWorkloadOxyClient(WEB_SHELL_PROFILE_LANE);
  return webShellProfileOxyClient;
}

/**
 * The client a one-off that stores gigabytes uploads through. Oxy answers a large upload's
 * `complete` only once it has assembled the object, which takes longer than the SDK's default
 * request timeout (5 s), and the SDK's large upload gives that call no timeout of its own.
 */
export function createLargeUploadOxyClient(): OxyServer {
  return createWorkloadOxyClient({ requestTimeout: 10 * 60_000 });
}

/** Test/lifecycle hook; no bearer is persisted. */
export function clearRuntimeOxyClient(): void {
  runtimeOxyClient = undefined;
  webShellProfileOxyClient = undefined;
}
