import commerceRoutes from './routes/commerce';
import {
  mediaRateLimiter,
  postWriteRateLimiter,
  negativeEthosPostWriteRateLimiter,
  negativeEthosLinkRateLimiter,
  signedOutListRateLimiters,
} from './middleware/security';
import { signedOutFirstPage } from './middleware/signedOutFirstPage';
import { createServicePublishingRouter } from './routes/servicePublishing';
import { createPost } from './controllers/posts/createPost';
import deckRoutes from './routes/deck.routes';
import filmCatalogRoutes, { filmSearchRoutes } from './routes/filmCatalog.routes';
import { getMentionPlusFeatures } from './controllers/mentionPlusFeatures.controller';
import { getPlusBillingCountry } from './controllers/plusBillingCountry.controller';
import { config } from './config';
import { createDeploymentAdmission } from './middleware/deployment-admission';
import { createEthosIdentityBinding } from './middleware/ethosIdentityBinding';
import { bodyHasLinks, whenEthosNegative } from './middleware/ethosLimits';
import express, { type RequestHandler } from 'express';
import type { OxyServer } from '@oxy.so/core/server';
import postsRouter, { publicPostsRouter } from './routes/posts';
import intentMediaRoutes from './routes/intentMedia';
import healthRoutes from './routes/health.routes';
import { legacyApiRootReadiness } from './routes/legacyRoot.routes';
import notificationsRouter from './routes/notifications';
import listsRoutes from './routes/lists';
import hashtagsRoutes from './routes/hashtags';
import searchRoutes from './routes/search';
import searchOverviewRoutes from './routes/searchOverview';
import feedRoutes from './routes/feed.routes';
import pollsRoutes from './routes/polls';
import jobsRoutes from './routes/jobs';
import jobsManagementRoutes from './routes/jobsManagement';
import jobApplicationsRoutes from './routes/jobApplications';
import jobMetricsRoutes from './routes/jobMetrics';
import customFeedsRoutes from './routes/customFeeds.routes';
import labelerRoutes from './routes/labeler.routes';
import statisticsRoutes, { publicStatisticsRouter } from './routes/statistics.routes';
import { trafficEventsRouter, trafficInsightsRouter } from './routes/trafficStatistics.routes';
import profileSettingsRoutes from './routes/profileSettings';
import appProfileRoutes from './routes/appProfile.routes';
import profileDesignRoutes from './routes/profileDesign';
import profileBadgeRoutes from './routes/profileBadge';
import profileByHandleRoutes from './routes/profileByHandle.routes';
import profileConnectionsRoutes from './routes/profileConnections';
import profileMediaRoutes from './routes/profileMedia';
import subscriptionsRoutes from './routes/subscriptions';
import pokesRoutes from './routes/pokes';
import alloChatRequestsRoutes from './routes/alloChatRequests';
import ethosStandingRoutes from './routes/ethosStanding.routes';
import storiesRoutes, { publicStoriesRouter } from './routes/stories.routes';
import starterPacksRoutes from './routes/starterPacks';
import gifsRoutes from './routes/gifs';
import articlesRoutes from './routes/articles';
import muteRoutes from './routes/mute.routes';
import muteWordsRoutes from './routes/muteWords.routes';
import privacyRoutes from './routes/privacy.routes';
import applePodcastRoutes, { applePodcastRateLimiter } from './routes/applePodcast.routes';
import profileLinkMentionsRoutes, {
  profileLinkMentionsRateLimiter,
} from './routes/profileLinkMentions.routes';
import lanesRoutes, { publicLanesRouter } from './routes/lanes.routes';
import channelWritersRoutes from './routes/channelWriters.routes';
import channelDeletionRoutes from './routes/channelDeletion.routes';
import communitiesRoutes from './routes/communities.routes';
import { membershipRoutes, publicMembershipRoutes } from './routes/memberships';
import { requireCommunitiesPreview } from './services/communities/communityPreview';
import reportsRoutes from './routes/reports.routes';
import moderationStatementsRoutes from './routes/moderationStatements.routes';
import { createPostBoostRouter, transparencyBoostRoutes } from './routes/postBoost.routes';
import { peableBoostCheckoutGateway } from './services/monetization/promotion/peableBoostGateway';
import { createPayerAge } from './middleware/payerAge';
import { createViewerAge } from './middleware/viewerAge';
import communityNotesRoutes from './routes/communityNotes.routes';
import { createCrowdSourceWebhookRoutes } from './routes/crowdSourceWebhook.routes';
import { createPeableBoostWebhookRoutes } from './routes/peableBoostWebhook.routes';
import { createPeableTipsWebhookRoutes } from './routes/peableTipsWebhook.routes';
import tipsRoutes, { createPublicTipsRouter } from './routes/tips.routes';
import { createOxyAccountEventsRoutes } from './routes/oxyAccountEvents.routes';
import { createOxyFileEventsRoutes } from './routes/oxyFileEvents.routes';
import trendingRoutes from './routes/trending.routes';
import topicsRoutes from './routes/topics.routes';
import topicContextRoutes from './routes/topicContext.routes';
import faircoinRoutes from './routes/faircoin.routes';
import entityFollowRoutes from './routes/entity-follow.routes';
import mediaRoutes from './routes/media';
import recommendationsRoutes from './routes/recommendations';
import webShellRoutes from './routes/webShell.routes';
import webTelemetryRoutes from './routes/webTelemetry.routes';
import importsRoutes from './routes/imports';
import watchRoutes from './routes/watch.routes';
import { downloadVideoFile, watchDownloads } from './routes/watchDownloads.routes';
import { DOWNLOAD_FILE_PATH } from './services/watch/watchDownloads';
import playlistsRoutes, { publicPlaylistsRouter } from './routes/playlists.routes';
import {
  apexFrontendProxy,
  isApexHost,
  isApexWebPlaneRequest,
} from './middleware/apexFrontendProxy';
import { createMcpOAuthRoutes } from './mcp/routes/mcpOAuth.routes';
import mcpBundlesRoutes from './mcp/routes/mcpBundles.routes';
import { createOptionalMcpAuth, createRequireMcpOrOxyAuth } from './mcp/middleware/mcpAuth';
import { createMcpEffectIdempotency } from './mcp/middleware/mcpEffectIdempotency';
import { createOptionalMentionCapabilityAuth } from './capabilities/capabilityAuth.middleware';
import { mentionCapabilityRateLimiter } from './capabilities/capabilityRateLimiter';
import { createMentionCapabilityEffectIdempotency } from './capabilities/capabilityEffectIdempotency.middleware';
import {
  webfingerRouter,
  actorRouter,
  apRateLimiter,
} from './connectors/activitypub/routes/engine.routes';
import federationContentRoutes from './connectors/activitypub/routes/ap.routes';
import federationApiRoutes from './connectors/connectors.routes';

/**
 * The public mounts whose answers are lists (beyond `/feed`, which carries the same limiters itself):
 * what a signed-out address reads there is bounded per IP (`signedOutListRateLimiters`).
 */
export const SIGNED_OUT_LIST_MOUNTS = [
  '/search',
  '/hashtags',
  '/trending',
  '/topics',
  '/feeds',
  '/recommendations',
  '/starter-packs',
  '/profile/connections',
  '/posts/hashtag',
  '/posts/topic',
  '/federation',
];

export interface AppRoutes {
  health: RequestHandler;
  webTelemetry: RequestHandler;
  legacyRoot: RequestHandler;
  webfinger: RequestHandler;
  apRateLimiter: RequestHandler;
  actor: RequestHandler;
  federationContent: RequestHandler;
  media: RequestHandler;
  /**
   * Mounted BEFORE `express.json` in `app.ts`. See the comment there — a webhook
   * signature covers the bytes that arrived, and a body parser destroys them.
   */
  crowdSourceWebhook: RequestHandler;
  /** Peable Boost events are authenticated over the raw request body. */
  peableBoostWebhook: RequestHandler;
  /** Peable's signed tip events, authenticated the same way (`POST /webhooks/peable/tips`). */
  peableTipsWebhook: RequestHandler;
  /**
   * `POST /webhooks/oxy/account-events`. Mounted beside the CrowdSource webhook,
   * ahead of the JSON parser and every auth layer: the signed token in the body
   * is its authentication (`routes/oxyAccountEvents.routes.ts`).
   */
  oxyAccountEvents: RequestHandler;
  /**
   * `POST /webhooks/oxy/files`. Same position and reasoning: Oxy's file events
   * are authenticated by an HMAC over the raw body
   * (`routes/oxyFileEvents.routes.ts`).
   */
  oxyFileEvents: RequestHandler;
  mcpOAuth: RequestHandler;
  webShell: RequestHandler;
  apexProxy: RequestHandler;
  publicApi: RequestHandler;
  requireAuth: RequestHandler;
  authenticatedApi: RequestHandler;
}

export interface CreateAppRoutesDependencies {
  oxy: OxyServer;
  optionalAuth: RequestHandler;
}

/** Compose route groups without creating an HTTP or Socket.IO server. */
export function createAppRoutes({ oxy, optionalAuth }: CreateAppRoutesDependencies): AppRoutes {
  const publicApi = express.Router();
  publicApi.use(mentionCapabilityRateLimiter);
  publicApi.use(createOptionalMentionCapabilityAuth());
  publicApi.use(createOptionalMcpAuth());
  publicApi.use(optionalAuth);
  // Here, once whoever signs the request in has run (the app-wide rate limiter, or the
  // authentications above), and before every route: the authenticated API is reached through this
  // router too, so nothing with an age limit is served without the reader's age at hand.
  publicApi.use(createViewerAge(oxy));
  if (config.deployment) {
    publicApi.use(optionalAuth, createDeploymentAdmission(config.deployment, true));
  }
  publicApi.use(createMentionCapabilityEffectIdempotency());
  const mcpEffectIdempotency = createMcpEffectIdempotency();
  publicApi.use(mcpEffectIdempotency);
  // Signed out, every list is its first page: a cursor is a 401 `signInRequired` and no answer
  // carries a next page (`middleware/signedOutFirstPage.ts`). Here, after the authentication above
  // has said who is reading, so it holds for every public list, present and future.
  publicApi.use(signedOutFirstPage);
  // The lists that are not feeds hold a signed-out address to the feed's per-IP budgets (the feed
  // router applies them itself), in production as the feed's are.
  if (config.runtime.isProduction) {
    publicApi.use(SIGNED_OUT_LIST_MOUNTS, ...signedOutListRateLimiters);
  }
  publicApi.get('/plus/features', getMentionPlusFeatures);
  publicApi.get('/plus/billing-country', getPlusBillingCountry);
  publicApi.use('/hashtags', hashtagsRoutes);
  publicApi.use('/apple-podcasts', applePodcastRateLimiter, applePodcastRoutes);
  // The film catalog's search (`GET /search/films`), public as the catalog is (a signed-out reader,
  // a TV before its sign-in, finds the films too); a signed-in reader's age band filters it.
  publicApi.use('/search/films', optionalAuth, filmSearchRoutes);
  // `/search/overview` on the PUBLIC api, one mount before the authenticated
  // `/search` below. This router declares only `/overview`, so `GET /search`
  // falls straight through to the authenticated one — the same
  // two-mounts-one-prefix arrangement `/posts`, `/statistics` and `/channels`
  // already use, and the comment on the `/channels` pair states the rule.
  //
  // Public because the overview's lanes answer everyone: a signed-out viewer
  // gets real hashtag, feed, pack and public-list results instead of a 401,
  // and the lanes that need identity report their own status.
  publicApi.use('/search', optionalAuth, searchOverviewRoutes);
  publicApi.use('/feed', optionalAuth, feedRoutes);
  publicApi.use('/posts', createPostBoostRouter(peableBoostCheckoutGateway, createPayerAge(oxy)));
  publicApi.use('/transparency', transparencyBoostRoutes);
  publicApi.use('/posts', optionalAuth, publicPostsRouter);
  // A story by its address read signed out (`/stories/<id>`), as a post's detail is; everything else under `/stories` is signed in.
  publicApi.use('/stories', optionalAuth, publicStoriesRouter);
  publicApi.use('/profile/design', profileDesignRoutes);
  publicApi.use('/profile/badge', profileBadgeRoutes);
  // A profile by handle, federated ones included: the web app asks here, never
  // Oxy, so remote discovery starts server-side under Mention's instance policy.
  publicApi.use('/profile/by-handle', optionalAuth, profileByHandleRoutes);
  publicApi.use('/profile/connections', profileConnectionsRoutes);
  publicApi.use('/commerce', commerceRoutes);
  // Whether a creator's profile shows the Tip action; the rest of `/tips` is the signed-in person's own.
  publicApi.use('/tips/creators', createPublicTipsRouter());
  // An article body is as readable as the post it belongs to, and the
  // controller asks the post ACL for that. Auth stays OPTIONAL so a public
  // article is still readable anonymously; it is what supplies the viewer the
  // gate needs to recognize an owner, a collaborator or a follower.
  publicApi.use('/articles', optionalAuth, articlesRoutes);
  publicApi.use('/trending', trendingRoutes);
  publicApi.use('/topics', topicsRoutes);
  publicApi.use('/topic-context', topicContextRoutes);
  // FairCoin's market, read from its Explorer by the server and kept a minute.
  publicApi.use('/faircoin', faircoinRoutes);
  publicApi.use('/federation', optionalAuth, federationApiRoutes);
  publicApi.use('/feeds', optionalAuth, customFeedsRoutes);
  publicApi.use('/recommendations', optionalAuth, recommendationsRoutes);
  publicApi.use('/starter-packs', optionalAuth, starterPacksRoutes);
  publicApi.use('/jobs', optionalAuth, jobsRoutes);
  publicApi.use('/jobs', optionalAuth, jobMetricsRoutes);
  // Reader-agnostic: the lanes a visitor needs to draw a publisher's tabs.
  publicApi.use('/lanes', optionalAuth, publicLanesRouter);
  // A channel's page is public, so its writers list is readable anonymously —
  // the reader's identity only decides whether a RESTRICTED channel is visible
  // at all. The disclosure gate itself is inside the route.
  publicApi.use('/channels', optionalAuth, channelWritersRoutes);
  publicApi.use('/membership-communities', optionalAuth, publicMembershipRoutes);
  // Anonymous traffic counters (#2371). Ahead of the public statistics router so
  // an event spends only its own limiter, not that router's as well.
  publicApi.use('/statistics', optionalAuth, trafficEventsRouter);
  publicApi.use('/statistics', optionalAuth, publicStatisticsRouter);
  // A playlist and someone's public playlists open signed out; the rest of `/playlists` falls
  // through to the authenticated mount below.
  publicApi.use('/playlists', optionalAuth, publicPlaylistsRouter);
  // Mention Watch's film catalog, by the reader's country and, signed in, their age (`/watch`
  // itself is the reader's history, below).
  publicApi.use('/watch/films', optionalAuth, filmCatalogRoutes);
  publicApi.get(`${DOWNLOAD_FILE_PATH}/:token`, downloadVideoFile);

  const authenticatedApi = express.Router();
  if (config.deployment) authenticatedApi.use(createDeploymentAdmission(config.deployment, false));
  // Signed-in people prove they use Mention before anything can count against them.
  authenticatedApi.use(createEthosIdentityBinding());
  authenticatedApi.use('/posts/intent-media', intentMediaRoutes);
  authenticatedApi.use('/posts', postsRouter);
  authenticatedApi.use(
    '/publishing/v1',
    ...(config.runtime.isProduction
      ? [
          postWriteRateLimiter,
          whenEthosNegative(negativeEthosPostWriteRateLimiter),
          whenEthosNegative(negativeEthosLinkRateLimiter, bodyHasLinks),
        ]
      : []),
    createServicePublishingRouter(createPost),
  );
  authenticatedApi.use('/lists', listsRoutes);
  authenticatedApi.use('/notifications', notificationsRouter);
  authenticatedApi.use('/statistics', trafficInsightsRouter);
  authenticatedApi.use('/statistics', statisticsRoutes);
  authenticatedApi.use('/search', searchRoutes);
  authenticatedApi.use('/labelers', labelerRoutes);
  authenticatedApi.use('/polls', pollsRoutes);
  authenticatedApi.use('/jobs', jobsManagementRoutes);
  authenticatedApi.use('/jobs', jobApplicationsRoutes);
  authenticatedApi.use('/profile/media', profileMediaRoutes);
  authenticatedApi.use('/profile/app-profile', appProfileRoutes);
  authenticatedApi.use('/profile', profileSettingsRoutes);
  authenticatedApi.use('/deck', deckRoutes);
  authenticatedApi.use('/subscriptions', subscriptionsRoutes);
  authenticatedApi.use('/gifs', gifsRoutes);
  authenticatedApi.use('/mute', muteRoutes);
  authenticatedApi.use('/mute-words', muteWordsRoutes);
  authenticatedApi.use('/privacy', privacyRoutes);
  // Authenticated because it takes author-typed URLs and answers with identities;
  // the mount is the gate, so the handler needs no auth check of its own.
  authenticatedApi.use('/mentions', profileLinkMentionsRateLimiter, profileLinkMentionsRoutes);
  authenticatedApi.use('/lanes', lanesRoutes);
  // The SAME `/channels` prefix the public writers router carries, one mount
  // later: that router hands an unmatched path straight on, so a `/channels`
  // route that needs a caller lands here behind `requireAuth` rather than needing
  // a second prefix for the same noun (`/posts` and `/statistics` are split the
  // same way).
  authenticatedApi.use('/channels', channelDeletionRoutes);
  authenticatedApi.use('/communities', requireCommunitiesPreview, communitiesRoutes);
  authenticatedApi.use('/membership-communities', membershipRoutes);
  authenticatedApi.use('/reports', reportsRoutes);
  authenticatedApi.use('/moderation', moderationStatementsRoutes);
  // Writing and rating a note are acts of a person, and CrowdSource is told who
  // by an id it has to be able to trust — so the session, not the body, names
  // the principal. That is the whole reason this is not a public mount.
  authenticatedApi.use('/community-notes', communityNotesRoutes);
  authenticatedApi.use('/pokes', pokesRoutes);
  authenticatedApi.use('/tips', tipsRoutes);
  // Allo's chats inside Mention: telling someone with no chat device yet that a message waits.
  authenticatedApi.use('/allo', alloChatRequestsRoutes);
  authenticatedApi.use('/ethos', ethosStandingRoutes);
  authenticatedApi.use('/stories', storiesRoutes);
  authenticatedApi.use('/entity-follows', entityFollowRoutes);
  authenticatedApi.use('/mcp/bundles', mcpBundlesRoutes);
  // Oxy Move's server-to-server content import. Behind `requireAuth` like every
  // route here, and then narrowed much further inside: only Move's service token
  // acting for a user passes (`requireMoveServiceCaller`), never a session.
  authenticatedApi.use('/imports', importsRoutes);
  authenticatedApi.use('/watch/downloads', watchDownloads);
  authenticatedApi.use('/watch', watchRoutes);
  authenticatedApi.use('/playlists', playlistsRoutes);

  return {
    health: healthRoutes,
    webTelemetry: webTelemetryRoutes,
    legacyRoot: legacyApiRootReadiness,
    webfinger: webfingerRouter,
    apRateLimiter,
    actor: actorRouter,
    federationContent: federationContentRoutes,
    media: express
      .Router()
      .use(mediaRateLimiter, createOptionalMcpAuth(), optionalAuth, mediaRoutes),
    crowdSourceWebhook: createCrowdSourceWebhookRoutes(),
    peableBoostWebhook: createPeableBoostWebhookRoutes(),
    peableTipsWebhook: createPeableTipsWebhookRoutes(),
    oxyAccountEvents: createOxyAccountEventsRoutes(),
    oxyFileEvents: createOxyFileEventsRoutes(),
    mcpOAuth: createMcpOAuthRoutes(),
    webShell: webShellRoutes,
    apexProxy: apexFrontendProxy,
    publicApi,
    requireAuth: createRequireMcpOrOxyAuth(oxy),
    authenticatedApi,
  };
}

export const appRoutePredicates = {
  isApexHost,
  isApexWebPlaneRequest,
};
