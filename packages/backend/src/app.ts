import { withGemiesSdkCsp } from '@gemies/server/csp';
import type { PublicDeploymentInfo } from '@mention/shared-types/deployment';
import { EXPECTED_VIEWER_HEADER } from '@mention/shared-types/common';
import {
  createOxySecurityHeaders,
  oxyTrustProxy,
  type OxyCspExtensions,
} from '@oxy.so/core/server';
import { OXY_TELEMETRY_REQUEST_HEADERS } from '@oxy.so/telemetry';
import compression from 'compression';
import express, { type ErrorRequestHandler, type Request, type RequestHandler } from 'express';
import type { AppRoutes } from './appRoutes';
import { jsonExceptInlineMedia } from './middleware/inlineMediaBody';
import {
  createAppAssociationRouter,
  getTheAppHandler,
  wellKnownNotFound,
} from './routes/appAssociation.routes';
import { resolveMentionSoftwareVersion } from './services/federation/mentionSoftwareVersion';
import {
  MENTION_NODEINFO,
  NODEINFO_VERSIONS,
  nodeinfoDiscovery,
  nodeinfoSoftware,
  type NodeinfoVersion,
} from './services/federation/nodeinfoDocument';
import {
  type NodeinfoLocalUsers,
  nodeinfoStatisticsExtension,
  nodeinfoUsage,
  type NodeinfoStatistics,
} from './services/federation/nodeinfoStatistics';

export interface AppMiddleware {
  /**
   * The Bloom edge Worker's proof of the reader behind it
   * (`middleware/bloomEdgeIdentity.ts`): first, so everything after reads the
   * reader's address and the edge's bot verdict.
   */
  edgeIdentity?: RequestHandler;
  activity?: RequestHandler;
  requestObservability: RequestHandler;
  /**
   * Bluesky handle hosts, `<label>.mention.earth` (`connectors/atproto/pds/handleHost.ts`):
   * answered whole before any route, so no app surface is served on them.
   */
  handleHost?: RequestHandler;
  /** Request-scoped Oxy content decisions (`services/moderation/contentAccessBatcher`). */
  contentAccessScope: RequestHandler;
  rateLimiter: RequestHandler;
  bruteForceProtection: RequestHandler;
  globalErrorHandler: ErrorRequestHandler;
}

export interface CreateAppDependencies {
  deployment?: PublicDeploymentInfo;
  /**
   * More origins of this same API (`api.mention.org`), added to the CSP's
   * `connect-src` beside the API origin, each with its `wss:` socket.
   */
  apiAliasOrigins?: readonly string[];
  frontendUrl?: string;
  federationDomain: string;
  isAllowedOrigin(origin: string): boolean;
  isApexHost(req: Request): boolean;
  isApexWebPlaneRequest(req: Request): boolean;
  /** Cached aggregates; rejects when none was ever measured. */
  getNodeinfoStatistics(): Promise<NodeinfoStatistics>;
  /** Oxy's registered-account total for this deployment; rejects when unavailable. */
  getNodeinfoLocalUsers(): Promise<NodeinfoLocalUsers>;
  logger: {
    debug(message: string, ...args: unknown[]): void;
  };
  middleware: AppMiddleware;
  routes: AppRoutes;
}

/**
 * Mention's additions to the Oxy CSP baseline (`@oxy.so/core/server`). Additive
 * only: the baseline already carries `'self'`, the Cloudflare Insights beacon
 * hosts, the Oxy API/CDN origins, inline styles and `data:` images/fonts, and
 * what the embedded Gemies SDK loads (its API and voice socket, the avatar runtime,
 * the voice worklets) is the SDK's own declaration (`withGemiesSdkCsp` below), so
 * nothing either provides is restated here — only what is specific to Mention.
 */
// `satisfies`, not an annotation: the type check against `OxyCspExtensions` is
// the same, but the inferred type keeps `connectSrc` a DEFINITE array. Under an
// annotation every key is optional, so spreading it below needs a `?? []` whose
// empty side this literal can never take — an unreachable branch that only
// exists to satisfy the declared type, and that coverage then reports forever.
const MENTION_CSP_EXTENSIONS = {
  connectSrc: [
    'blob:',
    'data:',
    // Live rooms are served by Syra's backend and LiveKit, not api.mention.earth.
    'https://api.syra.fm',
    'wss://api.syra.fm',
    'https://livekit.oxy.so',
    'wss://livekit.oxy.so',
    // Homiio case cards: `@oxy.so/homiio-sdk` reads its public batch API directly.
    'https://api.homiio.com',
    // Vibbr event cards: `@vibbr.co/sdk` reads its public card API directly.
    'https://api.vibbr.co',
    // Peable's payer API; sensitive card inputs stay inside provider-owned frames.
    'https://api.peable.to',
    'https://api.stripe.com',
  ],
  // Federated media is user-supplied and lives on arbitrary remote instances.
  imgSrc: ['blob:', 'https:'],
  mediaSrc: ['data:', 'blob:', 'https:'],
  // External embed players (`utils/embedPlayer.ts`) mount these in an iframe.
  frameSrc: [
    'https://checkout.peable.to',
    'https://js.stripe.com',
    'https://hooks.stripe.com',
    'https://www.youtube-nocookie.com',
    'https://www.youtube.com',
    'https://player.vimeo.com',
    'https://open.spotify.com',
    'https://player.twitch.tv',
    'https://clips.twitch.tv',
    'https://w.soundcloud.com',
    'https://embed.music.apple.com',
    'https://embedr.flickr.com',
    'https://bandcamp.com',
  ],
  workerSrc: ['blob:'],
  // Compiling WebAssembly, and nothing else: `eval` and `new Function` stay
  // refused. Stickers animate on the web with dotLottie, whose renderer is
  // ThorVG compiled to WebAssembly; the binary is served from this origin
  // (`frontend/lib/lottieWeb.web.ts`), so no script source is added. Without
  // it Bloom's `Sticker` still works — it shows the still image.
  // Only secure card fields are provider-hosted; the checkout layout remains Peable.
  scriptSrc: ["'wasm-unsafe-eval'", 'https://js.stripe.com'],
} satisfies OxyCspExtensions;

const ACTIVITY_PUB_BODY_TYPES = ['application/activity+json', 'application/ld+json'];

/**
 * Whether a request's body may be verified as an ActivityPub delivery: it is
 * addressed to the `/ap` inboxes, or it declares an ActivityPub media type.
 */
function carriesActivityPubBody(req: express.Request): boolean {
  if (req.path === '/ap' || req.path.startsWith('/ap/')) return true;
  const type = req.headers['content-type']?.toLowerCase() ?? '';
  return ACTIVITY_PUB_BODY_TYPES.some((activityType) => type.includes(activityType));
}

/**
 * Build the HTTP application only.
 *
 * All runtime-bearing dependencies are injected. This function never listens,
 * opens Postgres or Redis, creates Socket.IO, starts timers, or registers
 * schedulers.
 */
export function createApp(deps: CreateAppDependencies): express.Express {
  const { middleware, routes } = deps;
  const app = express();

  // The real client behind the ALB, and behind Cloudflare in front of it when the
  // hostname is proxied (mention.earth is): `trust proxy = 1` answered Cloudflare's
  // edge there, so every anonymous limiter keyed the whole apex on a few addresses.
  app.set('trust proxy', oxyTrustProxy);
  if (middleware.edgeIdentity) app.use(middleware.edgeIdentity);
  if (middleware.activity) app.use(middleware.activity);
  app.use(middleware.requestObservability);
  if (middleware.handleHost) app.use(middleware.handleHost);
  // One content-decision scope per request: its Oxy policy questions batch together.
  app.use(middleware.contentAccessScope);

  // CORS must precede every route so failures (including 429/500) carry it.
  app.use((req, res, next) => {
    res.vary('Origin');
    const origin = req.headers.origin;
    if (origin && deps.isAllowedOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    } else if (deps.frontendUrl) {
      res.setHeader('Access-Control-Allow-Origin', deps.frontendUrl);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      `Content-Type, Authorization, X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Date, X-Api-Version, ${OXY_TELEMETRY_REQUEST_HEADERS.join(', ')}, ${EXPECTED_VIEWER_HEADER}`,
    );
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    if (
      !deps.isApexHost(req) &&
      !req.path.startsWith('/ap/') &&
      !req.path.startsWith('/.well-known/')
    ) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    if (req.method === 'OPTIONS') {
      // Let the browser keep this preflight. Without a max-age Chrome keeps it
      // for 5 seconds, so every request that needs one — all of a signed-in
      // reader's (`Authorization` is not CORS-safelisted) and any carrying the
      // SDK's `X-Oxy-*` telemetry headers — paid a full extra round trip again
      // as soon as it repeated: the unread-count poll, a feed refetch, the same
      // post reopened. Browsers cache a preflight per method and URL, so a URL
      // seen for the first time still pays it. The allowed methods and headers
      // above are constant, so a longer cache cannot serve anything stale.
      // Browsers clamp the value (Chrome to 2 hours); 86400 matches api.oxy.so.
      res.setHeader('Access-Control-Max-Age', '86400');
      return res.status(204).end();
    }
    next();
  });

  app.use(routes.health);

  // `helmet` must stay a DIRECT dependency of this package even though nothing
  // here imports it: `@oxy.so/core` requires it at runtime but declares it as an
  // OPTIONAL peerDependency, so it is installed only because we declare it.
  // Dropping it from package.json uninstalls it and this call throws at boot.
  app.use(
    createOxySecurityHeaders({
      csp: withGemiesSdkCsp({
        ...MENTION_CSP_EXTENSIONS,
        connectSrc: [
          ...MENTION_CSP_EXTENSIONS.connectSrc,
          ...[
            deps.deployment?.apiBaseUrl ?? 'https://api.mention.earth',
            ...(deps.apiAliasOrigins ?? []),
          ].flatMap((origin) => [origin, origin.replace(/^https:/, 'wss:')]),
        ],
      }),
      helmet: {
        crossOriginResourcePolicy: { policy: 'cross-origin' },
        // Match the baseline's `frame-ancestors 'none'`; helmet's SAMEORIGIN
        // default would state a different policy to pre-CSP browsers.
        frameguard: { action: 'deny' },
        // Stated rather than inherited. helmet defaults to `no-referrer`, which
        // nobody here chose — it appears nowhere in `@oxy.so/core` — and which is
        // stricter than the web assumes. It sends nothing at all, so every site
        // Mention links to records the visit as direct traffic, and any third
        // party that identifies an embedder by referrer refuses to load: YouTube
        // answered error 153 (`ERROR_CODE_EMBEDDER_IDENTITY_MISSING_REFERRER`)
        // for exactly this reason until the player started overriding it.
        //
        // `strict-origin-when-cross-origin` is what a browser does with no header
        // at all. Cross-origin it sends the ORIGIN only — never the path, so
        // which post a reader is on still never leaves — and it sends nothing at
        // all when HTTPS downgrades to HTTP. The embed player keeps its own
        // element-level policy so a future tightening here cannot silently break
        // playback again.
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
        // helmet's `same-origin` severs `window.opener` once the Oxy bridge popup
        // reaches auth.oxy.so: the bridge got its code, had nobody to post it to
        // and closed, so every web sign-in landed on a device of its own and the
        // browser's one Oxy session never saw it (oxy#2368, measured on
        // mention.org). Our own popups must answer us; a cross-origin opener of
        // ours is still cut off. `@oxy.so/core` 7.56 makes this the default.
        crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      },
    }),
  );

  app.use(
    compression({
      filter: (req, res) => {
        if (req.headers['x-no-compression']) return false;
        if (req.path === '/media/proxy') return false;
        return compression.filter(req, res);
      },
      level: 6,
      threshold: 1024,
    }),
  );

  /**
   * MUST stay ahead of `express.json` below.
   *
   * A CrowdSource webhook signature covers the bytes that arrived, and once a JSON
   * parser has consumed the stream those bytes no longer exist. The `verify` hook
   * below keeps a UTF-8 STRING copy for ActivityPub HTTP signatures, which is not
   * what `@crowdsource.you/core/express` accepts — it looks for a Buffer, finds a
   * parsed `req.body` instead, and REFUSES rather than verifying a signature over a
   * re-serialisation. So mounting this after the parser does not silently verify the
   * wrong bytes; it fails every delivery, loudly. Mounted here anyway, because a
   * moderation decision that arrives correctly is better than one that arrives as an
   * error handler entry.
   *
   * It also sits ahead of the rate limiter, deliberately: the HMAC is the
   * authentication (§10.8) and it is verified over a body bounded by the
   * middleware's own limit, while a 429 to CrowdSource would put a decision back on
   * a retry schedule for no reason.
   */
  app.use('/webhooks', routes.crowdSourceWebhook);
  app.use('/webhooks', routes.peableBoostWebhook);
  app.use('/webhooks', routes.peableTipsWebhook);
  // Oxy's signed account-deletion events (OxyHQ/Mention#1169). Same position and
  // the same reasoning: the body is a signed token read raw, the token is the
  // authentication, and no session, admission or CSRF layer may stand in front.
  app.use('/webhooks', routes.oxyAccountEvents);
  // Oxy's file events (ADR 0043 D9): an HMAC over the raw body is the
  // authentication, so the same position for the same reason.
  app.use('/webhooks', routes.oxyFileEvents);

  const jsonBody = express.json({
    limit: '1mb',
    type: ['application/json', ...ACTIVITY_PUB_BODY_TYPES],
    // A UTF-8 copy of the bytes for ActivityPub HTTP signatures, which cover
    // the body as it arrived. Only an inbox delivery needs it, so every other
    // JSON body is not copied a second time.
    verify: (req: express.Request & { rawBody?: string }, _res, buffer) => {
      if (buffer?.length && carriesActivityPubBody(req)) req.rawBody = buffer.toString('utf8');
    },
  });
  // An inline media upload reads its own body, after authentication.
  app.use(jsonExceptInlineMedia(jsonBody));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.use((req, res, next) => {
    if (deps.isApexWebPlaneRequest(req)) return next();
    return middleware.rateLimiter(req, res, next);
  });
  app.use((req, res, next) => {
    if (deps.isApexWebPlaneRequest(req)) return next();
    return middleware.bruteForceProtection(req, res, next);
  });
  app.use(routes.webTelemetry);

  app.use((req, _res, next) => {
    const query = req.query;
    if (query && typeof query === 'object') {
      const filters: Record<string, express.Request['query'][string]> = {};
      for (const key of Object.keys(query)) {
        const match = key.match(/^filters\[(.+)\]$/);
        if (match && !filters[match[1]]) {
          filters[match[1]] = query[key];
        }
      }
      if (Object.keys(filters).length > 0) {
        // Express 5 exposes `req.query` through a prototype getter that reparses
        // the URL on every access. Mutating one getter result is therefore lost
        // before the route handler reads it. Pin the normalized value on this
        // request instance so every downstream access observes the same object.
        Object.defineProperty(req, 'query', {
          configurable: true,
          enumerable: true,
          writable: true,
          value: { ...query, filters },
        });
      }
    }
    next();
  });

  app.get('/', routes.legacyRoot);

  // This is process configuration, never a tenant selected using Host/forwarded headers.
  if (deps.deployment) {
    const deployment = deps.deployment;
    app.get('/.well-known/mention-instance', (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(deployment);
    });
    app.get('/manifest.json', (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.type('application/manifest+json').json({
        id: deployment.publicBaseUrl,
        name: deployment.branding.name,
        short_name: deployment.branding.name,
        description: deployment.branding.about,
        start_url: '/',
        scope: '/',
        display: 'standalone',
        theme_color: deployment.branding.accentColor,
        icons: deployment.branding.iconUrl
          ? [{ src: deployment.branding.iconUrl, sizes: 'any', purpose: 'any' }]
          : [],
        share_target: {
          action: '/compose',
          method: 'GET',
          enctype: 'application/x-www-form-urlencoded',
          params: { title: 'text', text: 'text', url: 'url' },
        },
      });
    });
  }

  // Federation endpoints must stay ahead of web shell and the apex proxy.
  app.use('/.well-known', routes.webfinger);
  // FediDB domain-ownership proof: the exact line, as a plain text file served
  // directly (a redirect does not count).
  app.get('/.well-known/fedidb-verification', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('text/plain').send('fedidb-verify=h5jrgk3yh6a5fttrucjovdmb6nynkbqbkruir8nh\n');
  });
  // Oxy verified-domain proof for mention.org on the `oxy` account: the token
  // alone, served directly. Clarity registers the job site against that domain,
  // and without the site it refuses every job Mention publishes. Public by
  // construction, like the line above.
  app.get('/.well-known/oxy-domain', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.type('text/plain').send('29a04fe994c0ad9bf6938cd9f7d1676a');
  });
  app.get('/.well-known/nodeinfo', (_req, res) => {
    res.json(nodeinfoDiscovery(deps.frontendUrl ?? `https://${deps.federationDomain}`));
  });
  const serveNodeinfo =
    (version: NodeinfoVersion): RequestHandler =>
    async (_req, res) => {
      let stats: NodeinfoStatistics | undefined;
      try {
        stats = await deps.getNodeinfoStatistics();
      } catch (error) {
        // Unknown is not zero: with no measurement ever made the counts are left
        // out (all optional in the schema), never published as 0.
        deps.logger.debug('nodeinfo: statistics unavailable, omitting counts', error);
      }
      let users: NodeinfoLocalUsers | undefined;
      try {
        users = await deps.getNodeinfoLocalUsers();
      } catch (error) {
        // Oxy has no snapshot yet, or is unreachable: omit, never publish 0.
        deps.logger.debug('nodeinfo: local user total unavailable, omitting', error);
      }
      // The figures are hourly aggregates; a document without them is only
      // briefly cacheable so the next poll can pick them up.
      res.setHeader('Cache-Control', stats ? 'public, max-age=1800' : 'public, max-age=60');
      res.json({
        version,
        software: nodeinfoSoftware(
          version,
          resolveMentionSoftwareVersion({
            deploymentVersion: deps.deployment?.software.version,
            releaseVersion: process.env.MENTION_RELEASE_VERSION,
          }),
        ),
        protocols: ['activitypub'],
        services: { inbound: [], outbound: [] },
        // NodeInfo `usage` is accounts and public content hosted here.
        // Remote actors and federated rows stay in the namespaced extension.
        usage: nodeinfoUsage(stats, users),
        openRegistrations: !deps.deployment || deps.deployment.signupPolicy === 'open',
        metadata: {
          ...MENTION_NODEINFO.node,
          ...(deps.deployment
            ? {
                nodeName: deps.deployment.branding.name,
                nodeDescription: deps.deployment.branding.about,
                sourceUrl: deps.deployment.software.sourceUrl,
                revision: deps.deployment.software.revision,
              }
            : {}),
          ...(stats
            ? { 'so.oxy.mention.statistics': nodeinfoStatisticsExtension(stats, users) }
            : {}),
        },
      });
    };
  for (const version of NODEINFO_VERSIONS) {
    app.get(`/nodeinfo/${version}`, serveNodeinfo(version));
  }
  app.use('/ap', routes.apRateLimiter);
  app.use('/ap', routes.actor);
  app.use('/ap', routes.federationContent);
  app.use('/media', routes.media);
  app.use(routes.mcpOAuth);
  // App Links / Universal Links. Pure and connection-free, so mounted directly.
  app.use(createAppAssociationRouter());
  // The one "get the app" link: the Play listing for an Android phone, the web's home for anything else.
  app.get('/app', getTheAppHandler(deps.frontendUrl ?? `https://${deps.federationDomain}`));
  // Every well-known document is served above. Anything else under this prefix
  // is a 404 here, NEVER a fall-through to the apex proxy below, whose SPA
  // fallback answers 200 text/html for any path — which is how
  // assetlinks.json and the AASA were "served" as the app shell.
  app.use('/.well-known', wellKnownNotFound);

  app.use('/', routes.webShell);
  app.use(routes.apexProxy);
  app.use('/', routes.publicApi);
  app.use('/', routes.requireAuth, routes.authenticatedApi);

  app.use(middleware.globalErrorHandler);
  return app;
}

export default createApp;
