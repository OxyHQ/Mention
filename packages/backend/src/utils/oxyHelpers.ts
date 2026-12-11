import { declaredActingFor, personActingFor, type RequestSafetyContext } from './safetyRequester';
import type {
  OxyAccountAccess,
  OxyCallerRequest,
  OxyServer,
  OxyUserClient,
} from '@oxy.so/core/server';
import { ForegroundOxyProfileClient } from '../services/accounts/ForegroundOxyProfileClient';
import type { AccountAccessReader } from '../services/accounts/publishAsAccount';
import { extractBearerToken } from '@oxy.so/mcp';
import { OxyPrivacyUnavailableError, type OxyClient } from './privacyHelpers';
import { config } from '../config';
import { logger } from './logger';
import { getRuntimeOxyClient, getWebShellProfileOxyClient } from '../runtime/oxyClient';

const OXY_MCP_CONNECTION_VIEWER_GRAPH_PATH = '/auth/mcp/oauth/connections/viewer-graph';

/**
 * Create the Oxy client appropriate for the verified request identity.
 *
 * Normal Oxy sessions get the person's own user client (`oxy.asUser`). MCP
 * requests MUST NOT plant the resource-bound MCP bearer into an Oxy client;
 * instead they present their original connection proof to the shared authority.
 * A capability ticket's account and an account another Oxy service acts for
 * are read on Mention's own declared authority (`oxy.actingFor`, ADR 0066):
 * nothing of the incoming request is forwarded as a session.
 */
export function createScopedOxyClient(req: RequestSafetyContext): OxyClient | undefined {
  const declared = declaredActingFor(req);
  if (declared) return getServiceOxyClient().actingFor(declared);
  const delegatedUserId = req.mcp?.activeUserId?.trim();
  if (req.mcp) {
    if (!delegatedUserId) {
      throw new Error('Verified delegated request is missing its effective Oxy account');
    }
    const connectionToken = req.mcp ? extractBearerToken(req.headers ?? {}) : undefined;
    return createServiceDelegatedOxyClient(delegatedUserId, connectionToken ?? undefined);
  }
  const person = callerOxyUser(req);
  const viewerId = req.user?.id;
  if (!person || !viewerId) return person;
  return personRelationsClient(
    person,
    getServiceOxyClient().actingFor(personActingFor(req, viewerId)),
  );
}

/**
 * A person's session as the privacy and graph reads see it: the four relation lists (blocked, restricted,
 * following, followers) on Mention's own credential acting for the person, which Oxy's registry declares for
 * Mention (`oxy:privacy` and `oxy:follows` read, ADR 0066); the reads Oxy derives from the session itself (the
 * viewer graph, mutuals, follows of follows, the owner-only profile) on the person's client.
 *
 * Why the credential: those lists are read on nearly every signed-in request, and with the person's bearer each
 * read was charged to the person's own Oxy budget, shared with everything the app itself asks Oxy. A reader who
 * used Mention for a while spent it, Oxy answered 429, and the blocked/restricted half, which fails closed, made
 * their replies 503. Acting for them, the reads are charged to Mention's service budget instead.
 */
function personRelationsClient(person: OxyUserClient, acting: OxyClient): OxyClient {
  return {
    users: person.users,
    privacy: acting.privacy,
    follows: {
      following: (userId) => acting.follows.following(userId),
      followers: (userId) => acting.follows.followers(userId),
      viewerGraph: () => person.follows.viewerGraph(),
      mutualIds: (params) => person.follows.mutualIds(params),
      followsOfFollowsIds: (params) => person.follows.followsOfFollowsIds(params),
    },
  };
}

/**
 * The person's own Oxy client (`oxy.asUser`), for the Oxy endpoints that are
 * authorized against the authenticated USER and honour no service-token
 * delegation (`GET /accounts`, an asset's visibility, the batch file ACL).
 *
 * `undefined` for a request that carries no person session: anonymous, or one
 * authenticated by an MCP connection, a capability ticket or a service token —
 * none of which is a session, so none is ever planted on a user client. Only
 * the bearer the auth middleware VERIFIED (`req.accessToken`) is used, never a
 * raw `Authorization` header.
 *
 * The client caches nothing and holds no process-wide resource, so one per
 * request needs no disposal (`withUser` is the form for a single call).
 */
export function callerOxyUser(req: RequestSafetyContext): OxyUserClient | undefined {
  if (req.mcp || req.capability || req.serviceApp || !req.accessToken) return undefined;
  return getServiceOxyClient().asUser(req.accessToken);
}

/**
 * The caller's effective access in an Oxy account, asked of Oxy with the
 * request's own verified bearer: `oxy.accountAccessFor(req, accountId, { fresh })`
 * bound to this request, for the gates in `services/accounts/publishAsAccount`.
 *
 * `fresh` every time, because every gate behind it guards a write or a private
 * read and a revoked member must lose the right on their next request; the SDK
 * caches positive answers only, never a refusal or an outage. Memoized per
 * REQUEST (the promise, failures included): a batch naming one account several
 * times (`POST /posts/thread` in beast mode) asks Oxy once and refuses
 * consistently. Never hoisted past the request — it answers for one person.
 *
 * `undefined` for a request with no person session, as {@link callerOxyUser}.
 */
export function callerAccountAccess(
  req: RequestSafetyContext & OxyCallerRequest,
): AccountAccessReader | undefined {
  if (req.mcp || req.capability || req.serviceApp || !req.accessToken) return undefined;
  const oxy = getServiceOxyClient();
  const answers = new Map<string, Promise<OxyAccountAccess>>();
  return (accountId) => {
    let answer = answers.get(accountId);
    if (!answer) {
      answer = oxy.accountAccessFor(req, accountId, { fresh: true });
      answers.set(accountId, answer);
    }
    return answer;
  };
}

/**
 * The Oxy catalogue this backend approves for the signed-in who-to-follow
 * ranking: Oxy's active `oxy` registration (id, version, digest). A new
 * catalogue version is registered by Oxy's deploy (oxy ADR 0048), which prints
 * the binding; change it here and deploy. Until then Oxy refuses the tickets:
 * `ticket_catalog_no_longer_current`.
 */
export const FOREGROUND_CATALOG_BINDING = {
  registrationId: '01a16014-f77e-7013-b414-50deb9b61c60',
  version: '1.1.0',
  digest: '8cb3806c6caaade2f2b7b11d7a057907eb9a0d957f75334b8cb55f5d2c7bb658',
} as const;

/** A person's own HTTP request only; an MCP connection, ticket or service call ranks without it. */
export function createForegroundOxyProfileClient(
  req: RequestSafetyContext,
): ForegroundOxyProfileClient | undefined {
  if (!req.user || req.mcp || req.capability || req.serviceApp) return undefined;
  if (!req.oxyActor || req.oxyActor.effectiveAccountId !== req.user.id)
    throw new Error('FOREGROUND_REQUESTER_REQUIRED');
  return new ForegroundOxyProfileClient(
    getServiceOxyClient(),
    req.user.id,
    FOREGROUND_CATALOG_BINDING,
    req.oxyActor.actorAccountId,
  );
}

/** Own service operations share the process workload identity, never a customer key. */
export function getServiceOxyClient(): OxyServer {
  return getRuntimeOxyClient();
}

/**
 * The same identity on the public profile page's own request queue, so a crawl
 * of profile pages cannot fill the queue every other Oxy call waits in
 * (`runtime/oxyClient.ts`).
 */
export function getWebShellProfileClient(): OxyServer {
  return getWebShellProfileOxyClient();
}

function unwrapDataEnvelope(value: unknown): unknown {
  if (value && typeof value === 'object' && 'data' in value) {
    return (value as { data?: unknown }).data;
  }
  return value;
}

interface DelegatedViewerGraph {
  followingIds?: unknown;
  mutualIds?: unknown;
  blockedIds?: unknown;
  restrictedIds?: unknown;
}

/**
 * Read one bounded id list off the graph Oxy returned for the served account.
 * A missing or non-array list is an error, never an empty result: treating it
 * as "no blocks/restrictions" would disclose the accounts the viewer hid.
 */
function connectionGraphIds(
  graph: DelegatedViewerGraph,
  key: 'blockedIds' | 'restrictedIds' | 'mutualIds',
): string[] {
  const ids = graph[key];
  if (!Array.isArray(ids)) {
    throw new Error(`Oxy connection viewer graph is missing ${key}`);
  }
  return ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * Privacy/graph client for an MCP bundle member or a capability-assigned
 * account. Every read is made with Mention's service credential; the incoming
 * token is never installed as an Oxy session.
 *
 * BLOCKS AND RESTRICTIONS. Oxy answers `GET /users/me/graph` with the EMPTY
 * graph for any service-token caller, by design: its viewer is a bare
 * `X-Oxy-User-Id` header, and blocks and restrictions are private. Reading the
 * privacy lists off that 200 said "this viewer blocks nobody", the fail-OPEN
 * `getUserIdsFromPrivacyList` exists to prevent.
 *
 * A CENTRAL MCP request can prove more than a header can: its connector's live
 * access token. `POST /auth/mcp/oauth/connections/viewer-graph` takes that token
 * as proof (only for a resource Mention registered) and answers the graph of
 * the account the connection is serving, chosen by Oxy. The answer is refused
 * unless that account is the one this request serves: Oxy's choice and ours
 * must agree, or the lists would filter some other account's view.
 *
 * Without such a token (a legacy MCP token, a capability ticket), there is still
 * no way to resolve the lists, so the two privacy reads refuse with
 * `SERVICE_DELEGATION_NOT_AUTHORIZED`: fail closed.
 *
 * The follow ids are NOT a privacy decision: a caller that cannot resolve them
 * degrades its ranking, which every graph read here already soft-fails to.
 */
function createServiceDelegatedOxyClient(viewerId: string, connectionToken?: string): OxyClient {
  const client = getServiceOxyClient();

  let connectionGraph: Promise<DelegatedViewerGraph> | undefined;
  const readConnectionGraph = (token: string): Promise<DelegatedViewerGraph> => {
    connectionGraph ??= client
      .serviceRequest<unknown>('POST', OXY_MCP_CONNECTION_VIEWER_GRAPH_PATH, { token })
      .then((response) => {
        const body = unwrapDataEnvelope(response) as
          | { account_id?: unknown; graph?: unknown }
          | null
          | undefined;
        if (!body || typeof body !== 'object' || !body.graph || typeof body.graph !== 'object') {
          throw new Error('Oxy connection viewer graph response is malformed');
        }
        if (body.account_id !== viewerId) {
          throw Object.assign(
            new Error(
              'Oxy answered the viewer graph of a different account than this request serves',
            ),
            { code: 'MCP_CONNECTION_ACCOUNT_MISMATCH' },
          );
        }
        return body.graph as DelegatedViewerGraph;
      });
    return connectionGraph;
  };

  const delegationRefused = (): Promise<never> =>
    Promise.reject(
      Object.assign(
        new Error('Viewer graph requires the existing central OAuth connection proof'),
        { code: 'SERVICE_DELEGATION_NOT_AUTHORIZED' },
      ),
    );

  const viewerGraph = (): Promise<unknown> => {
    if (connectionToken) return readConnectionGraph(connectionToken);
    return delegationRefused();
  };

  const privacyList = async (listType: 'blocked' | 'restricted'): Promise<unknown[]> => {
    if (!connectionToken) {
      throw new OxyPrivacyUnavailableError(listType, {
        code: 'SERVICE_DELEGATION_NOT_AUTHORIZED',
      });
    }
    const graph = await readConnectionGraph(connectionToken);
    return listType === 'blocked'
      ? connectionGraphIds(graph, 'blockedIds').map((blockedId) => ({ blockedId }))
      : connectionGraphIds(graph, 'restrictedIds').map((restrictedId) => ({ restrictedId }));
  };

  return {
    privacy: {
      blocked(): Promise<unknown[]> {
        return privacyList('blocked');
      },
      restricted(): Promise<unknown[]> {
        return privacyList('restricted');
      },
    },
    follows: {
      // The graph object itself, never the `{ data }` envelope the raw service
      // request carries, so the shape matches OxyServices.follows.viewerGraph.
      viewerGraph(): Promise<unknown> {
        return viewerGraph();
      },
      following(userId: string): Promise<unknown> {
        return client.follows.following(userId);
      },
      followers(userId: string): Promise<unknown> {
        return client.follows.followers(userId);
      },
      // The connection graph carries the served account's mutuals; without the
      // connection proof there is no viewer to read them for.
      async mutualIds(params?: { limit?: number }): Promise<string[]> {
        if (!connectionToken) return delegationRefused();
        const ids = connectionGraphIds(await readConnectionGraph(connectionToken), 'mutualIds');
        return params?.limit === undefined ? ids : ids.slice(0, params.limit);
      },
      // Oxy has no connection-proof read of the two-hop walk.
      followsOfFollowsIds(): Promise<string[]> {
        return delegationRefused();
      },
    },
  };
}

/**
 * Oxy Files of the request's verified account. An external MCP connection keeps
 * its connection grant; everything else is Mention acting for the account on
 * its declared `oxy:files` (ADR 0066), the person's own session included.
 */
export function requesterFiles(
  req: RequestSafetyContext,
  tool: 'upload-media' | 'upload-media-from-url',
) {
  const accountId = req.user?.id;
  if (!accountId) throw new Error('Verified media account is missing');
  const assets = getServiceOxyClient().assets;
  if (req.mcp) {
    const connectionToken = extractBearerToken(req.headers ?? {});
    if (!connectionToken || req.mcp.activeUserId !== accountId)
      throw new Error('Verified media connection proof is missing');
    return assets.withMcpMediaRequester({ connectionToken, accountId, tool });
  }
  const declared = declaredActingFor(req);
  if (declared) {
    if (declared.accountId !== accountId) throw new Error('Verified media account is missing');
    return assets.actingFor(declared);
  }
  if (!req.accessToken) throw new Error('Verified media session is missing');
  return assets.actingFor(personActingFor(req, accountId));
}

export interface ServiceUserMediaUploadResult {
  fileId: string;
  contentType: string;
}
/** Public post media, stored in the verified account's Oxy Files. */
export async function uploadServiceUserMedia(params: {
  requester: RequestSafetyContext;
  ownerUserId: string;
  buffer: Buffer;
  contentType: string;
  fileName: string;
}): Promise<ServiceUserMediaUploadResult> {
  if (params.requester.user?.id !== params.ownerUserId) throw new Error('Media account mismatch');
  const file = await requesterFiles(params.requester, 'upload-media').uploadUserMedia(
    params.ownerUserId,
    new Uint8Array(params.buffer),
    params.contentType,
    { originalName: params.fileName, visibility: 'public' },
  );
  return { fileId: file.id, contentType: params.contentType };
}

/**
 * Bound on one visibility change (`assets.setVisibility`), in ms. Oxy moves the
 * original AND every variant under the `public/` prefix before it answers, one
 * S3 copy after another, so a long video takes seconds — past the SDK's 5s
 * default for JSON calls. Timing out there would not undo the change (Oxy
 * finishes it), but the post or profile would be written before its media is
 * servable.
 */
export const MEDIA_VISIBILITY_TIMEOUT_MS = 60_000;

/**
 * Promote an Oxy asset that a user has set as public-facing profile media
 * (e.g. the Mention profile banner) to `public` visibility, so it renders for
 * anonymous viewers.
 *
 * Why this is needed: profile media is displayed by a bare `<img>`/`Image`,
 * which cannot send an Authorization header or a signed token. A private Oxy
 * asset requested anonymously is denied (403 on `/assets/:id/stream`, 404 on
 * the public CDN), so the banner never renders — not even for the owner.
 * Oxy already does this for avatars/banners owned via `PUT /users/me`
 * (`assetService.ensureOwnedAssetPublic`), but the Mention banner is a
 * Mention-only field that never flows through that endpoint, so Mention must
 * promote it itself.
 *
 * Auth path: Oxy's `PATCH /assets/:id/visibility` requires a session-based
 * user bearer token and enforces `file.ownerUserId === req.user._id`. A service
 * token (no `sessionId`) is rejected by that route, so this MUST use the
 * owner's own access token — which is exactly the token on the authenticated
 * profile-settings request. A user client (`oxy.withUser`, never the shared
 * server's session) keeps it race-safe under concurrent requests.
 *
 * Best-effort and owner-gated by Oxy: it skips empty/temp/absolute refs, never
 * throws, and never blocks the profile update. A non-owner or already-public
 * asset is a no-op on the Oxy side.
 *
 * @param accessToken - The authenticated owner's Oxy session bearer token.
 * @param fileId - The Oxy file id just persisted as profile media.
 */
export async function ensureProfileMediaPublic(
  accessToken: string | undefined,
  fileId: string,
): Promise<void> {
  if (!accessToken) return;
  // Only bare Oxy file ids are promotable. Skip empties, client-side temp ids,
  // and absolute URLs (federated/external media has no Oxy visibility flag).
  if (!fileId || fileId.startsWith('temp-') || /^https?:\/\//i.test(fileId)) return;

  try {
    await getServiceOxyClient().withUser(accessToken, (user) =>
      user
        .withCallOptions({ timeout: MEDIA_VISIBILITY_TIMEOUT_MS })
        .assets.setVisibility(fileId, 'public'),
    );
    logger.info('[oxyHelpers] Promoted profile media asset to public', { fileId });
  } catch (error) {
    // Non-fatal: a failed visibility flip must never block the profile update.
    // Ownership/already-public cases are handled on the Oxy side; log the rest.
    logger.warn('[oxyHelpers] Failed to promote profile media asset to public', {
      fileId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Mention's Oxy `Application` `_id`. Sent as `clientId` on
 * `POST /profiles/recommendations` so Oxy selects Mention's per-app weight
 * profile when scoring recommendations (`REC_SCORING_V2`). When unset the Oxy
 * endpoint falls back to its default weight profile, so the value is optional
 * and the recommendation adapter simply omits `clientId` rather than failing.
 *
 * Provisioned separately from the service credential. Keep production
 * credential identifiers and secret storage locations out of repository docs.
 */
export function getMentionOxyClientId(): string | undefined {
  return config.identity.mentionOxyClientId;
}
