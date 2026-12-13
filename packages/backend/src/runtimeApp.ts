import { publicDeploymentInfo } from '@mention/shared-types/deployment';
import type { RequestHandler } from 'express';
import { createOxyRateLimit } from '@oxy.so/core/server';
import { createApp } from './app';
import { appRoutePredicates, createAppRoutes } from './appRoutes';
import { config } from './config';
import { initConnectors } from './connectors';
import { RedisStore } from './middleware/rateLimitStore';
import { bruteForceProtection } from './middleware/security';
import { bloomEdgeIdentity } from './middleware/bloomEdgeIdentity';
import { createOptionalAuth } from './middleware/optionalAuth';
import { routeRateLimitByBearer } from './mcp/middleware/mcpRateLimiter';
import { requestObservability } from './middleware/requestObservability';
import { contentAccessScope } from './services/moderation/contentAccessBatcher';
import { blueskyHandleHost } from './middleware/blueskyHandleHost';
import { findAccountByHandle } from './db/atproto/accountRepository';
import {
  nodeinfoLocalUsersCached,
  nodeinfoStatisticsCached,
} from './services/federation/nodeinfoCache';
import { getRuntimeOxyClient } from './runtime/oxyClient';
import { globalErrorHandler } from './utils/error';
import { isAllowedOrigin } from './utils/allowedOrigins';
import { logger } from './utils/logger';

/** Compose production HTTP dependencies. Runtime bootstrap calls this once. */
export function createRuntimeApp(activity?: RequestHandler) {
  initConnectors();

  // `serviceIdentity`: this client never holds a user session, so without it
  // every read it makes (web-shell profiles, `users.get` fallbacks, `from:`
  // operators) went out anonymous and was charged to the cluster's one NAT
  // address, paying oxy-api's +500 ms `slowDown` past 100 anonymous requests
  // per 15 minutes (#1173). With it they carry Mention's service token.
  const oxy = getRuntimeOxyClient();

  // `rate-limit:api:` belongs to THIS limiter — the app-wide one, whose scope is
  // the entire API surface. Route-level limiters must not reuse it: they key
  // authenticated callers as `user:<id>` exactly as this one does, so a shared
  // prefix is a shared counter, and the Lua in `rateLimitStore` hands the whole
  // key one TTL — whichever limiter creates it. See `middleware/rateLimiter.ts`.
  const redisStore = new RedisStore({
    prefix: 'rate-limit:api:',
    windowMs: 15 * 60 * 1000,
  });
  const rateLimiter = routeRateLimitByBearer(createOxyRateLimit(oxy, { store: redisStore }));
  const optionalAuth = createOptionalAuth(oxy);
  const routes = createAppRoutes({ oxy, optionalAuth });

  const app = createApp({
    deployment: config.deployment ? publicDeploymentInfo(config.deployment) : undefined,
    apiAliasOrigins: config.web.apiAliasOrigins,
    frontendUrl: config.frontendUrl,
    federationDomain: config.federationDomain,
    isAllowedOrigin,
    ...appRoutePredicates,
    // An hourly planner estimate, never a scan per poller — see
    // `countLocalPostsCached`.
    getNodeinfoStatistics: nodeinfoStatisticsCached,
    getNodeinfoLocalUsers: nodeinfoLocalUsersCached,
    logger,
    middleware: {
      edgeIdentity: bloomEdgeIdentity(
        config.web.bloomEdgeKey,
        config.federation.crawlerSignalHeader,
        config.web.originCountryKey,
      ),
      activity,
      requestObservability,
      handleHost: blueskyHandleHost({
        findAccount: findAccountByHandle,
        webOrigin: config.frontendUrl,
      }),
      contentAccessScope,
      rateLimiter,
      bruteForceProtection,
      globalErrorHandler,
    },
    routes,
  });

  return { app, oxy };
}
