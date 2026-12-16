import { MtnConfig } from '../config';
import { promotionLifecycleJob } from '../services/monetization/promotion/lifecycle';
import { logger } from '../utils/logger';

/**
 * Start all in-process schedulers. Invoked by LeaderElection ONLY on the task
 * that holds the scheduler leadership lock. Redis failure pauses all singleton
 * schedulers; the HTTP API may degrade, but no task self-elects without a
 * lease. Each service logs its own startup status.
 */
export function startSchedulers(): void {
  try {
    const {
      crosspostReconciliationJob,
    } = require('../services/federation/CrosspostReconciliationJob');
    crosspostReconciliationJob.start();
  } catch (error) {
    logger.warn('Failed to start cross-post reconciliation job', error);
  }

  // Feed job scheduler
  try {
    const { feedJobScheduler } = require('../services/feed/FeedJobScheduler');
    feedJobScheduler.start();
  } catch (error) {
    logger.warn('Failed to start feed job scheduler', error);
  }

  // Trending Service (30-min calculation interval)
  try {
    const { trendingService } = require('../services/trending/TrendingService');
    trendingService.initialize();
  } catch (error) {
    logger.warn('Failed to initialize trending service', error);
  }

  // FairCoin's market (45-s interval): the one Explorer reader, and the `faircoin:updated` notice.
  try {
    const { faircoinMarketWatcher } = require('../services/faircoin/faircoinMarketWatcher');
    faircoinMarketWatcher.start();
  } catch (error) {
    logger.warn('Failed to start the FairCoin market watcher', error);
  }

  // Explore warm-up (4-min interval): keeps the day of posts Explore scores in the
  // database cache so a cold anonymous build is seconds, not a full disk read.
  try {
    const { exploreWarmer } = require('../services/feed/ExploreWarmer');
    exploreWarmer.start();
  } catch (error) {
    logger.warn('Failed to start explore warmer', error);
  }

  // Post Classification Service (5-min interval; no-ops unless inference is configured)
  try {
    const {
      postClassificationService,
    } = require('../services/moderation/PostClassificationService');
    postClassificationService.start();
  } catch (error) {
    logger.warn('Failed to start post classification service', error);
  }

  // Topic Service (daily AI enrichment of topic metadata)
  try {
    const { topicService } = require('../services/topics/TopicService');
    topicService.start();
  } catch (error) {
    logger.warn('Failed to initialize topic service', error);
  }

  // Federation Job Scheduler (also owns the media-cache worker + eviction jobs)
  try {
    const { federationJobScheduler } = require('../services/federation/FederationJobScheduler');
    federationJobScheduler.start();
  } catch (error) {
    logger.warn('Failed to start federation job scheduler', error);
  }

  // Follower Snapshot Job (leader-gated + env-gated on REDIS_URL): samples
  // follower counts for active authors, powering the `risingCreators` feed
  // source's follower-growth delta. Timers are unref'd; inline no-op without Redis.
  try {
    const { followerSnapshotJob } = require('../services/accounts/followerSnapshotJob');
    followerSnapshotJob.start();
  } catch (error) {
    logger.warn('Failed to start follower snapshot job', error);
  }

  // Daily account activity summaries (leader-gated + env-gated on REDIS_URL): rolls
  // the tracked accounts' activity per UTC day so insights reach past the 90 days
  // of raw telemetry (#2371). Bounded per tick; timers are unref'd.
  try {
    const { accountActivityRollupJob } = require('../services/engagement/accountActivityRollup');
    accountActivityRollupJob.start();
  } catch (error) {
    logger.warn('Failed to start account activity rollup job', error);
  }

  if (MtnConfig.promotion.enabled) promotionLifecycleJob.start();

  // Registers this deployment's local accounts with Oxy for NodeInfo's user total
  // (#1748). Bounded batches from a Redis cursor; see the job's header.
  try {
    const {
      applicationAccountRegistrationJob,
    } = require('../services/accounts/applicationAccountRegistrationJob');
    applicationAccountRegistrationJob.start();
  } catch (error) {
    logger.warn('Failed to start application account registration job', error);
  }

  // Casualty snapshots for topic context notices (leader-gated): reads the public
  // figures API at most every six hours, and only while the feature is on.
  try {
    const { casualtySyncJob } = require('../services/topicContext/casualtySync');
    casualtySyncJob.start();
  } catch (error) {
    logger.warn('Failed to start casualty sync job', error);
  }

  // Expiry sweep (leader-gated): Postgres has no TTL index, so this deletes
  // rows past each `db/expiry.ts` registry entry's retention, in bounded
  // batches, every ten minutes (OxyHQ/Mention#1187).
  try {
    const { expirySweepJob } = require('../services/scheduling/ExpirySweepJob');
    expirySweepJob.start();
  } catch (error) {
    logger.warn('Failed to start expiry sweep job', error);
  }

  // Story countdown reminders (leader-gated): every minute, tells the readers who asked when a
  // countdown sticker ended.
  try {
    const { storyCountdownJob } = require('../services/stories/StoryCountdownJob');
    storyCountdownJob.start();
  } catch (error) {
    logger.warn('Failed to start story countdown job', error);
  }

  // Clarity observation deletions (leader-gated): every minute, Clarity forgets the federated cards of deleted posts
  // and of cards an edit replaced (`clarity_observation_deletions`).
  try {
    const {
      clarityObservationDeletionJob,
    } = require('../services/federation/ClarityObservationDeletionJob');
    clarityObservationDeletionJob.start();
  } catch (error) {
    logger.warn('Failed to start Clarity observation deletion job', error);
  }

  // Quality account notes (leader-gated, quiet hours only): reads again the
  // notes that weigh against an account, a few per minute. A no-op while
  // `QUALITY_STORE` is off.
  try {
    const { accountQualityReviewJob } = require('../services/quality/store/accountReviewJob');
    accountQualityReviewJob.start();
  } catch (error) {
    logger.warn('Failed to start account quality review job', error);
  }

  // Per-instance Ethos (leader-gated, quiet hours, once a day): measures how often juries confirmed spam from
  // each remote instance. The figures are applied to ranking only while Oxy's Ethos scoring is on.
  try {
    const { instanceEthosJob } = require('../services/ethos/instanceEthosJob');
    instanceEthosJob.start();
  } catch (error) {
    logger.warn('Failed to start instance Ethos job', error);
  }

  // IndexNow (leader-gated, production only): sends the public URLs that were
  // published, edited or removed, at most once every five minutes.
  try {
    const { indexNowJob } = require('../services/webshell/indexNowJob');
    indexNowJob.start();
  } catch (error) {
    logger.warn('Failed to start IndexNow job', error);
  }

  // SEO sitemaps are NOT built here: the build streams every eligible post and
  // gzips 64 shards, which is work a task serving requests should not share its
  // event loop with. It runs as its own scheduled one-shot task
  // (`scripts/buildSitemaps.ts`).

  // CrowdSource reconciliation (leader-gated, and gated on being able to deliver):
  // finds reports whose durable delivery event is missing or dead-lettered. The
  // outbox DISPATCHER runs on every task (lease-claimed in Postgres); this sweep
  // scans the whole table, so one task is enough.
  try {
    const {
      moderationReconciliationJob,
    } = require('../services/moderation/ModerationReconciliationJob');
    moderationReconciliationJob.start();
  } catch (error) {
    logger.warn('Failed to start moderation reconciliation job', error);
  }

  // Oxy moderation directives (leader-gated): reads Oxy's feed of restrict / geo_restrict / restore
  // orders for posts Oxy cannot act on, at most every 60 s and on boot, carries each out and
  // acknowledges it (`services/moderation/directives`; oxy legal-flows design §1.5). Nothing inbound.
  try {
    const {
      moderationDirectiveJob,
    } = require('../services/moderation/directives/ModerationDirectiveJob');
    moderationDirectiveJob.start();
  } catch (error) {
    logger.warn('Failed to start moderation directive job', error);
  }

  // Oxy account-deletion reconciliation (leader-gated): reads Oxy's signed
  // account-event feed forward from a durable cursor and re-runs unfinished
  // erasures, so a missed webhook can never leave a deleted person's data here
  // (OxyHQ/Mention#1169). Single-flight across replicas by leadership.
  try {
    const {
      accountEventReconciliationJob,
    } = require('../services/accounts/accountErasure/AccountEventReconciliationJob');
    accountEventReconciliationJob.start();
  } catch (error) {
    logger.warn('Failed to start account event reconciliation job', error);
  }

  // Follow sync (leader-gated): reads Oxy's follow feed and brings the remote
  // half of each changed follow in step (Oxy ADR 0069). A no-op while
  // `FEDERATION_FOLLOW_SYNC` is off.
  try {
    const { followSyncJob } = require('../services/federation/followSync/FollowSyncJob');
    followSyncJob.start();
  } catch (error) {
    logger.warn('Failed to start follow sync job', error);
  }

  // Blocklist proposal sweep (leader-gated): reads the blocklists other
  // instances publish and leaves newly corroborated domains in a review queue.
  // It PROPOSES only — it cannot block anything, by construction (see
  // services/federation/BlocklistProposalService). Due-ness lives in the run
  // history, not in this timer, so a weekly sweep still happens on a service
  // that redeploys daily.
  try {
    const {
      blocklistProposalScheduler,
    } = require('../services/federation/BlocklistProposalScheduler');
    blocklistProposalScheduler.start();
  } catch (error) {
    logger.warn('Failed to start blocklist proposal scheduler', error);
  }

  // Nightly Oxy file-reference reconciliation (leader-gated, ADR 0043 D6):
  // sends every entity type's full inventory of file uses so Oxy's references
  // cannot drift from Mention's data. It always applies; due-ness lives in its
  // run history.
  try {
    const {
      fileReferenceReconciliationScheduler,
    } = require('../services/media/oxyFiles/fileReferenceReconciliation');
    fileReferenceReconciliationScheduler.start();
  } catch (error) {
    logger.warn('Failed to start Oxy file reference reconciliation', error);
  }

  // Bluesky Jetstream (leader-gated): one subscription across the fleet for live
  // posts and deletes, resumed from its durable cursor
  // (`connectors/atproto/jetstream/`).
  try {
    const { atprotoConnector } = require('../connectors/atproto/AtprotoConnector');
    atprotoConnector.startLiveIngestion();
  } catch (error) {
    logger.warn('Failed to start Bluesky Jetstream ingestion', error);
  }
}

/**
 * Stop all in-process schedulers. Invoked by LeaderElection when this task
 * loses leadership (another task took over) or during graceful shutdown.
 * Each stop is isolated so one failure does not prevent stopping the rest.
 * Async only for the Jetstream consumer, which saves its cursor on the way out.
 *
 * NOTE: FeedSeenPostsService's in-memory cleanup interval is intentionally NOT
 * stopped here — it is per-process memory hygiene for a request-time fallback
 * cache, not a shared cron job, so every task (leader or not) must keep it.
 */
export async function stopSchedulers(): Promise<void> {
  promotionLifecycleJob.stop();
  try {
    const {
      crosspostReconciliationJob,
    } = require('../services/federation/CrosspostReconciliationJob');
    crosspostReconciliationJob.stop();
  } catch (error) {
    logger.warn('Failed to stop cross-post reconciliation job', error);
  }

  try {
    const { feedJobScheduler } = require('../services/feed/FeedJobScheduler');
    feedJobScheduler.stop();
  } catch (error) {
    logger.warn('Failed to stop feed job scheduler', error);
  }

  try {
    const { trendingService } = require('../services/trending/TrendingService');
    trendingService.cleanup();
  } catch (error) {
    logger.warn('Failed to stop trending service', error);
  }

  try {
    const { faircoinMarketWatcher } = require('../services/faircoin/faircoinMarketWatcher');
    faircoinMarketWatcher.stop();
  } catch (error) {
    logger.warn('Failed to stop the FairCoin market watcher', error);
  }

  try {
    const { exploreWarmer } = require('../services/feed/ExploreWarmer');
    exploreWarmer.stop();
  } catch (error) {
    logger.warn('Failed to stop explore warmer', error);
  }

  try {
    const {
      postClassificationService,
    } = require('../services/moderation/PostClassificationService');
    postClassificationService.stop();
  } catch (error) {
    logger.warn('Failed to stop post classification service', error);
  }

  try {
    const { topicService } = require('../services/topics/TopicService');
    topicService.stop();
  } catch (error) {
    logger.warn('Failed to stop topic service', error);
  }

  try {
    const { federationJobScheduler } = require('../services/federation/FederationJobScheduler');
    federationJobScheduler.stop();
  } catch (error) {
    logger.warn('Failed to stop federation job scheduler', error);
  }

  try {
    const { followerSnapshotJob } = require('../services/accounts/followerSnapshotJob');
    followerSnapshotJob.stop();
  } catch (error) {
    logger.warn('Failed to stop follower snapshot job', error);
  }

  try {
    const { casualtySyncJob } = require('../services/topicContext/casualtySync');
    casualtySyncJob.stop();
  } catch (error) {
    logger.warn('Failed to stop casualty sync job', error);
  }

  try {
    const { accountActivityRollupJob } = require('../services/engagement/accountActivityRollup');
    accountActivityRollupJob.stop();
  } catch (error) {
    logger.warn('Failed to stop account activity rollup job', error);
  }

  try {
    const {
      applicationAccountRegistrationJob,
    } = require('../services/accounts/applicationAccountRegistrationJob');
    applicationAccountRegistrationJob.stop();
  } catch (error) {
    logger.warn('Failed to stop application account registration job', error);
  }

  try {
    const { accountQualityReviewJob } = require('../services/quality/store/accountReviewJob');
    accountQualityReviewJob.stop();
  } catch (error) {
    logger.warn('Failed to stop account quality review job', error);
  }

  try {
    const { instanceEthosJob } = require('../services/ethos/instanceEthosJob');
    instanceEthosJob.stop();
  } catch (error) {
    logger.warn('Failed to stop instance Ethos job', error);
  }

  try {
    const { indexNowJob } = require('../services/webshell/indexNowJob');
    indexNowJob.stop();
  } catch (error) {
    logger.warn('Failed to stop IndexNow job', error);
  }

  try {
    const { expirySweepJob } = require('../services/scheduling/ExpirySweepJob');
    expirySweepJob.stop();
  } catch (error) {
    logger.warn('Failed to stop expiry sweep job', error);
  }

  try {
    const { storyCountdownJob } = require('../services/stories/StoryCountdownJob');
    storyCountdownJob.stop();
  } catch (error) {
    logger.warn('Failed to stop story countdown job', error);
  }

  try {
    const {
      moderationReconciliationJob,
    } = require('../services/moderation/ModerationReconciliationJob');
    moderationReconciliationJob.stop();
  } catch (error) {
    logger.warn('Failed to stop moderation reconciliation job', error);
  }

  try {
    const {
      moderationDirectiveJob,
    } = require('../services/moderation/directives/ModerationDirectiveJob');
    moderationDirectiveJob.stop();
  } catch (error) {
    logger.warn('Failed to stop moderation directive job', error);
  }

  try {
    const {
      accountEventReconciliationJob,
    } = require('../services/accounts/accountErasure/AccountEventReconciliationJob');
    accountEventReconciliationJob.stop();
  } catch (error) {
    logger.warn('Failed to stop account event reconciliation job', error);
  }

  try {
    const { followSyncJob } = require('../services/federation/followSync/FollowSyncJob');
    followSyncJob.stop();
  } catch (error) {
    logger.warn('Failed to stop follow sync job', error);
  }

  try {
    const {
      blocklistProposalScheduler,
    } = require('../services/federation/BlocklistProposalScheduler');
    blocklistProposalScheduler.stop();
  } catch (error) {
    logger.warn('Failed to stop blocklist proposal scheduler', error);
  }

  try {
    const {
      fileReferenceReconciliationScheduler,
    } = require('../services/media/oxyFiles/fileReferenceReconciliation');
    fileReferenceReconciliationScheduler.stop();
  } catch (error) {
    logger.warn('Failed to stop Oxy file reference reconciliation', error);
  }

  // Awaited, so the cursor of the last handled batch is saved before the
  // leadership lock (and on shutdown, Postgres) goes.
  try {
    const { atprotoConnector } = require('../connectors/atproto/AtprotoConnector');
    await atprotoConnector.stopLiveIngestion();
  } catch (error) {
    logger.warn('Failed to stop Bluesky Jetstream ingestion', error);
  }
}
