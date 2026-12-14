import { discoveryBatch } from './discoveryBatch';
import { DeliveryAuthorizationDeniedError } from '@oxy.so/federation/node';
import { findErasedAccountUsernames } from '../../db/accountErasures/accountErasureRepository';
import { logger } from '../../utils/logger';
import { FEDERATION_ENABLED } from '../../connectors/activitypub/constants';
import { instagramGraphConnector } from '../../connectors/instagram/InstagramGraphConnector';
import { atprotoConnector } from '../../connectors/atproto/AtprotoConnector';
import {
  claimOutboxBackfill,
  findActorsWithOutboxByUris,
  findOutboxBackfillCandidates,
  findFollowedBackfillCandidates,
  findStaleActorsForRefresh,
  updateOutboxBackfill,
  type OutboxBackfillCandidate,
  type OutboxBackfillPatch,
  type OutboxSyncActorRef,
  type StaleActorRef,
} from '../../db/federation/actorRepository';
import { MtnConfig } from '@mention/shared-types';
import {
  missedByPush,
  planFollowedPolls,
  recordFollowedPoll,
  type FollowedPollPlan,
} from '../../connectors/activitypub/followedPollSchedule';
import { actorsAwaitingRetry, recordActorRefreshAttempt } from './actorRefreshBackoff';
import { distinctRemoteActorUris, existsFollow } from '../../db/federation/followRepository';
import { discoveryAdmission } from '../../connectors/activitypub/importAdmission';
import { config } from '../../config';
import {
  findDueDeliveries,
  findUnmigratedDeliveries,
  getNextRetryTime,
  markDeliveriesMigrated,
  deleteMigratedDeliveries,
  recordDeliveryAttempt,
} from '../../db/federation/deliveryQueueRepository';
import {
  activityPubConnector,
  isPermanentlyUnavailableOutboxReason,
} from '../../connectors/activitypub/ActivityPubConnector';
import { runCacheWorkerOnce } from '../media/mediaCache/cacheWorker';
import { copyPostsShowing } from '../../connectors/shared/remotePostMedia';
import { runEvictionOnce } from '../media/mediaCache/evictionJob';
import { drainFederatedMediaDeletions } from '../media/mediaCache/federatedMediaDeletion';
import { drainFileReferenceSync } from '../media/oxyFiles/fileReferenceSync';
import { syncMediaChanges } from '../media/mediaChangeSync';
import { runFederatedBannerMirrors } from './federatedBannerMirror';
import { syncRemoteGraphMirror } from '../../connectors/remoteGraphMirror';
import { isMediaCacheEnabled } from '../media/mediaCache/oxyMediaStore';
import {
  MEDIA_CACHE_EVICTION_INTERVAL_MS,
  MEDIA_CACHE_WORKER_INTERVAL_MS,
} from '../media/mediaCache/constants';
import { isQueueEnabled } from '../../queue/connection';
import { getDeliveryQueue, getPeriodicQueue } from '../../queue/queues';
import { queueAdmissionMode } from '../../queue/admissionMode';
import { settleDeliveryOverflow } from '../../queue/deliveryOverflow';
import { enqueueDeliveryWithJobId } from '../../queue/producers';
import {
  PERIODIC_REFRESH_STALE_ACTORS,
  PERIODIC_SYNC_FOLLOWED_OUTBOX,
  PERIODIC_RECENT_OUTBOX_BACKFILL,
  PERIODIC_MEDIA_CACHE_WORKER,
  PERIODIC_MEDIA_CACHE_EVICTION,
  PERIODIC_COMPUTE_INTEREST_SCORES,
  PERIODIC_FLUSH_ENDORSEMENT_OUTBOX,
  PERIODIC_FLUSH_AFFINITY_EVENTS,
  PERIODIC_INSTAGRAM_GRAPH_SYNC,
  PERIODIC_FEDERATED_MEDIA_DELETIONS,
  FEDERATED_MEDIA_DELETIONS_INTERVAL_MS,
  PERIODIC_FEDERATED_BANNER_MIRRORS,
  FEDERATED_BANNER_MIRRORS_INTERVAL_MS,
  PERIODIC_OXY_FILE_REFERENCE_SYNC,
  OXY_FILE_REFERENCE_SYNC_INTERVAL_MS,
  PERIODIC_OXY_MEDIA_CHANGE_SYNC,
  OXY_MEDIA_CHANGE_SYNC_INTERVAL_MS,
  PERIODIC_REMOTE_GRAPH_MIRROR,
  REMOTE_GRAPH_MIRROR_INTERVAL_MS,
  REFRESH_STALE_ACTORS_INTERVAL_MS,
  SYNC_FOLLOWED_OUTBOX_INTERVAL_MS,
  RECENT_OUTBOX_BACKFILL_INTERVAL_MS,
  COMPUTE_INTEREST_SCORES_INTERVAL_MS,
  FLUSH_ENDORSEMENT_OUTBOX_INTERVAL_MS,
  FLUSH_AFFINITY_EVENTS_INTERVAL_MS,
  INSTAGRAM_GRAPH_SYNC_INTERVAL_MS,
  DELIVERY_DRAIN_INTERVAL_MS,
  DELIVERY_DRAIN_PAGE_SIZE,
  DELIVERY_DRAIN_WINDOW_MS,
  DELIVERY_OVERFLOW_SETTLE_MS,
} from '../../queue/constants';
import type { PeriodicTaskName } from '../../queue/types';
import { interestScoreService } from '../feed/InterestScoreService';
import { endorsementSignalService } from '../feed/EndorsementSignalService';
import { affinityEventService } from '../feed/AffinityEventService';
import { lookupOxyUsers } from '../../utils/oxyUserLookup';
import type { User } from '@oxy.so/core';

/** Staleness threshold after which an actor profile is re-fetched. */
const ACTOR_STALE_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Legacy (no-Redis) table-backed delivery-retry loop cadence. */
const DELIVERY_RETRY_INTERVAL_MS = 60 * 1000; // 1 minute

/** Legacy startup delay before the initial outbox sync + recent backfill run. */
const INITIAL_SYNC_STARTUP_DELAY_MS = 30 * 1000; // 30 seconds

/** Candidates one followed outbox read takes: the newest page. */
const FOLLOWED_OUTBOX_LIMIT = 20;

/** Max number of stale actors refreshed per scheduled run. */
const ACTOR_REFRESH_BATCH_SIZE = 50;

/** Import at most the 100 most recent importable outbox activities per actor. */
const OUTBOX_RECENT_BACKFILL_LIMIT = 100;

/** Per-run cap for one actor; larger history is advanced by persisted cursor. */
const OUTBOX_RECENT_BACKFILL_BATCH_SIZE = 20;

/** Bound page fan-out per actor/run; the cursor continues on the next scheduler tick. */
const OUTBOX_RECENT_BACKFILL_MAX_PAGES_PER_RUN = 5;

/** Number of actors advanced per scheduler run. */
const OUTBOX_RECENT_BACKFILL_ACTOR_BATCH_SIZE = 10;

/** Per-actor distributed lock TTL for recent outbox backfill. */
const OUTBOX_RECENT_BACKFILL_LOCK_MS = 10 * 60 * 1000;
/** Followed accounts each run walks on top of the general batch (`findFollowedBackfillCandidates`). */
const OUTBOX_FOLLOWED_BACKFILL_BATCH_SIZE = 10;

class FederationJobScheduler {
  private actorRefreshInterval: ReturnType<typeof setInterval> | null = null;
  private deliveryRetryInterval: ReturnType<typeof setInterval> | null = null;
  private outboxSyncInterval: ReturnType<typeof setInterval> | null = null;
  private outboxBackfillInterval: ReturnType<typeof setInterval> | null = null;
  private mediaCacheWorkerInterval: ReturnType<typeof setInterval> | null = null;
  private mediaCacheEvictionInterval: ReturnType<typeof setInterval> | null = null;
  private interestScoresInterval: ReturnType<typeof setInterval> | null = null;
  private endorsementOutboxInterval: ReturnType<typeof setInterval> | null = null;
  private affinityEventsInterval: ReturnType<typeof setInterval> | null = null;
  private instagramGraphSyncInterval: ReturnType<typeof setInterval> | null = null;
  private federatedMediaDeletionsInterval: ReturnType<typeof setInterval> | null = null;
  private oxyFileReferenceSyncInterval: ReturnType<typeof setInterval> | null = null;
  private oxyMediaChangeSyncInterval: ReturnType<typeof setInterval> | null = null;
  private federatedBannerMirrorsInterval: ReturnType<typeof setInterval> | null = null;
  private remoteGraphMirrorInterval: ReturnType<typeof setInterval> | null = null;

  // Startup delay timeout handles (cleared in stop())
  private initialSyncTimeout: ReturnType<typeof setTimeout> | null = null;

  // Overlap guards — prevent concurrent runs when intervals fire faster than jobs complete
  private isSyncFollowedActorsPostsRunning = false;
  private isSyncRecentOutboxBackfillsRunning = false;
  private isRetryFailedDeliveriesRunning = false;
  private isMediaCacheWorkerRunning = false;
  private isMediaCacheEvictionRunning = false;
  private isComputeInterestScoresRunning = false;
  private isFlushEndorsementOutboxRunning = false;
  private isFlushAffinityEventsRunning = false;
  private isInstagramGraphSyncRunning = false;
  private isFederatedMediaDeletionsRunning = false;
  private isOxyFileReferenceSyncRunning = false;
  private isOxyMediaChangeSyncRunning = false;
  private isFederatedBannerMirrorsRunning = false;
  private isRemoteGraphMirrorRunning = false;

  /** Enforced queue capacity: hands waiting `federation_delivery_queue` rows to the queue. */
  private deliveryDrainInterval: ReturnType<typeof setInterval> | null = null;
  /** Counts leadership terms, so a drain ends with the one that started it. */
  private drainTerm = 0;
  private drainingTerm: number | null = null;

  /** True when this scheduler registered BullMQ repeatable jobs (queue mode). */
  private usingQueue = false;

  start(): void {
    if (!FEDERATION_ENABLED) {
      logger.info('Federation disabled — job scheduler not started');
      return;
    }

    // Invoked ONLY by the elected scheduler leader (via leaderElection →
    // startSchedulers). Two transports:
    //  - Queue mode (Redis configured): register BullMQ repeatable jobs so each
    //    periodic task runs once across the fleet, and drain any in-flight
    //    `federation_delivery_queue` rows into the BullMQ delivery queue. Delivery RETRIES are owned by
    //    BullMQ, so there is no in-process delivery-retry interval here.
    //  - Legacy mode (no Redis): keep the in-process setInterval scheduler and
    //    the table-backed delivery-retry loop. This is the local-dev / degraded path.
    if (isQueueEnabled()) {
      this.usingQueue = true;
      void this.registerRepeatableJobs().catch((err) =>
        logger.error('Failed to register federation repeatable jobs:', err),
      );
      this.drainTableDeliveries();
      // An enforced full queue turns deliveries away to the table; they return as
      // it empties. Otherwise nothing refuses them and the drain at start is enough.
      if (queueAdmissionMode() === 'enforce') {
        this.deliveryDrainInterval = setInterval(
          () => this.drainTableDeliveries(DELIVERY_DRAIN_WINDOW_MS),
          DELIVERY_DRAIN_INTERVAL_MS,
        );
        this.deliveryDrainInterval.unref?.();
      }
      logger.info('Federation job scheduler started (BullMQ queue mode)');
      return;
    }

    this.usingQueue = false;
    this.startLegacyIntervals();
    logger.info('Federation job scheduler started (in-process interval mode)');
  }

  /**
   * Legacy in-process scheduler. Used only when Redis/BullMQ is not configured
   * (local dev or a degraded boot). Cadences are unchanged from the original
   * implementation, now sourced from named constants.
   */
  private startLegacyIntervals(): void {
    // Refresh stale actor profiles every 6 hours
    this.actorRefreshInterval = setInterval(() => {
      this.refreshStaleActors().catch((err) => logger.error('Actor refresh job failed:', err));
    }, REFRESH_STALE_ACTORS_INTERVAL_MS);
    this.actorRefreshInterval.unref?.();

    // Retry failed deliveries every minute (`federation_delivery_queue`)
    this.deliveryRetryInterval = setInterval(() => {
      this.retryFailedDeliveries().catch((err) => logger.error('Delivery retry job failed:', err));
    }, DELIVERY_RETRY_INTERVAL_MS);
    this.deliveryRetryInterval.unref?.();

    this.outboxSyncInterval = setInterval(() => {
      this.syncFollowedActorsPosts().catch((err) => logger.error('Outbox sync job failed:', err));
    }, SYNC_FOLLOWED_OUTBOX_INTERVAL_MS);
    this.outboxSyncInterval.unref?.();

    this.outboxBackfillInterval = setInterval(() => {
      this.syncRecentOutboxBackfills().catch((err) =>
        logger.error('Recent outbox backfill job failed:', err),
      );
    }, RECENT_OUTBOX_BACKFILL_INTERVAL_MS);
    this.outboxBackfillInterval.unref?.();

    // Media-cache worker + eviction intervals are only created when the cache is
    // enabled; while disabled they would no-op every tick, so we avoid arming the
    // timers at all. Enabling the cache requires a redeploy, so creating them at
    // boot is sufficient (no runtime flip to observe).
    if (isMediaCacheEnabled()) {
      // Drain pending federated-media cache jobs (download remote → upload to Oxy).
      this.mediaCacheWorkerInterval = setInterval(() => {
        this.runMediaCacheWorker().catch((err) =>
          logger.error('Media cache worker job failed:', err),
        );
      }, MEDIA_CACHE_WORKER_INTERVAL_MS);
      this.mediaCacheWorkerInterval.unref?.();

      // Mirror federated banners (a sweep that cannot upload would only burn attempts).
      this.federatedBannerMirrorsInterval = setInterval(() => {
        this.runFederatedBannerMirrors().catch((err) =>
          logger.error('Federated banner mirror sweep failed:', err),
        );
      }, FEDERATED_BANNER_MIRRORS_INTERVAL_MS);
      this.federatedBannerMirrorsInterval.unref?.();

      // Evict idle cached media from Oxy S3 (activity-based TTL).
      this.mediaCacheEvictionInterval = setInterval(() => {
        this.runMediaCacheEviction().catch((err) =>
          logger.error('Media cache eviction job failed:', err),
        );
      }, MEDIA_CACHE_EVICTION_INTERVAL_MS);
      this.mediaCacheEvictionInterval.unref?.();
    }

    // Recommendation-signal jobs (interest-score recompute + endorsement-outbox
    // drain). Always armed — they are not gated on the media cache.
    this.interestScoresInterval = setInterval(() => {
      this.computeInterestScores().catch((err) =>
        logger.error('Interest score recompute job failed:', err),
      );
    }, COMPUTE_INTEREST_SCORES_INTERVAL_MS);
    this.interestScoresInterval.unref?.();

    this.endorsementOutboxInterval = setInterval(() => {
      this.flushEndorsementOutbox().catch((err) =>
        logger.error('Endorsement outbox flush job failed:', err),
      );
    }, FLUSH_ENDORSEMENT_OUTBOX_INTERVAL_MS);
    this.endorsementOutboxInterval.unref?.();

    this.affinityEventsInterval = setInterval(() => {
      this.flushAffinityEvents().catch((err) =>
        logger.error('Affinity events flush job failed:', err),
      );
    }, FLUSH_AFFINITY_EVENTS_INTERVAL_MS);
    this.affinityEventsInterval.unref?.();

    // Federated-media deletions — ALWAYS armed: a post deleted at its source must
    // not live on as a re-hosted file, whatever else is switched off.
    this.federatedMediaDeletionsInterval = setInterval(() => {
      this.drainFederatedMediaDeletions().catch((err) =>
        logger.error('Federated media deletion drain failed:', err),
      );
    }, FEDERATED_MEDIA_DELETIONS_INTERVAL_MS);
    this.federatedMediaDeletionsInterval.unref?.();

    // Oxy file references — ALWAYS armed (the drain itself honours its pause
    // switch): an application file Oxy sees unreferenced for a day is collected.
    this.oxyFileReferenceSyncInterval = setInterval(() => {
      this.syncOxyFileReferences().catch((err) =>
        logger.error('Oxy file reference drain failed:', err),
      );
    }, OXY_FILE_REFERENCE_SYNC_INTERVAL_MS);
    this.oxyFileReferenceSyncInterval.unref?.();

    // Oxy media changes — ALWAYS armed: a video's posts get its HLS URL from it.
    this.oxyMediaChangeSyncInterval = setInterval(() => {
      this.syncOxyMediaChanges().catch((err) => logger.error('Oxy media change sync failed:', err));
    }, OXY_MEDIA_CHANGE_SYNC_INTERVAL_MS);
    this.oxyMediaChangeSyncInterval.unref?.();

    this.remoteGraphMirrorInterval = setInterval(() => {
      this.syncRemoteGraphMirror().catch((err) =>
        logger.error('Remote graph mirror sweep failed:', err),
      );
    }, REMOTE_GRAPH_MIRROR_INTERVAL_MS);
    this.remoteGraphMirrorInterval.unref?.();

    // Instagram Graph sync — armed only when the connector is configured, for
    // the same reason as the media-cache timers: a disabled job would no-op
    // every tick, and enabling it requires a redeploy anyway.
    if (instagramGraphConnector.enabled) {
      this.instagramGraphSyncInterval = setInterval(() => {
        this.syncInstagramFollowedAccounts().catch((err) =>
          logger.error('Instagram Graph sync job failed:', err),
        );
      }, INSTAGRAM_GRAPH_SYNC_INTERVAL_MS);
      this.instagramGraphSyncInterval.unref?.();
    }

    // Stagger startup tasks to let DB connections warm up
    this.initialSyncTimeout = setTimeout(() => {
      this.syncFollowedActorsPosts().catch((err) =>
        logger.error('Initial outbox sync failed:', err),
      );
      this.syncRecentOutboxBackfills().catch((err) =>
        logger.error('Initial recent outbox backfill failed:', err),
      );
    }, INITIAL_SYNC_STARTUP_DELAY_MS);
    this.initialSyncTimeout.unref?.();
  }

  /**
   * Register the periodic federation tasks as BullMQ repeatable jobs.
   * `upsertJobScheduler` is idempotent per scheduler id, so re-registering on
   * each leadership acquisition never creates duplicate schedules. The
   * media-cache schedules are only registered when the cache is enabled.
   */
  private async registerRepeatableJobs(): Promise<void> {
    const queue = getPeriodicQueue();
    if (!queue) return;

    const upsert = async (
      schedulerId: string,
      everyMs: number,
      task: PeriodicTaskName,
    ): Promise<void> => {
      await queue.upsertJobScheduler(
        schedulerId,
        { every: everyMs },
        { name: task, data: { task } },
      );
    };

    await upsert(
      PERIODIC_REFRESH_STALE_ACTORS,
      REFRESH_STALE_ACTORS_INTERVAL_MS,
      'refreshStaleActors',
    );
    await upsert(
      PERIODIC_SYNC_FOLLOWED_OUTBOX,
      SYNC_FOLLOWED_OUTBOX_INTERVAL_MS,
      'syncFollowedActorsPosts',
    );
    await upsert(
      PERIODIC_RECENT_OUTBOX_BACKFILL,
      RECENT_OUTBOX_BACKFILL_INTERVAL_MS,
      'syncRecentOutboxBackfills',
    );
    await upsert(
      PERIODIC_COMPUTE_INTEREST_SCORES,
      COMPUTE_INTEREST_SCORES_INTERVAL_MS,
      'computeInterestScores',
    );
    await upsert(
      PERIODIC_FLUSH_ENDORSEMENT_OUTBOX,
      FLUSH_ENDORSEMENT_OUTBOX_INTERVAL_MS,
      'flushEndorsementOutbox',
    );
    await upsert(
      PERIODIC_FLUSH_AFFINITY_EVENTS,
      FLUSH_AFFINITY_EVENTS_INTERVAL_MS,
      'flushAffinityEvents',
    );

    if (isMediaCacheEnabled()) {
      await upsert(
        PERIODIC_MEDIA_CACHE_WORKER,
        MEDIA_CACHE_WORKER_INTERVAL_MS,
        'runMediaCacheWorker',
      );
      await upsert(
        PERIODIC_MEDIA_CACHE_EVICTION,
        MEDIA_CACHE_EVICTION_INTERVAL_MS,
        'runMediaCacheEviction',
      );
      await upsert(
        PERIODIC_FEDERATED_BANNER_MIRRORS,
        FEDERATED_BANNER_MIRRORS_INTERVAL_MS,
        'runFederatedBannerMirrors',
      );
    }

    await upsert(
      PERIODIC_FEDERATED_MEDIA_DELETIONS,
      FEDERATED_MEDIA_DELETIONS_INTERVAL_MS,
      'drainFederatedMediaDeletions',
    );

    await upsert(
      PERIODIC_OXY_MEDIA_CHANGE_SYNC,
      OXY_MEDIA_CHANGE_SYNC_INTERVAL_MS,
      'syncOxyMediaChanges',
    );

    await upsert(
      PERIODIC_OXY_FILE_REFERENCE_SYNC,
      OXY_FILE_REFERENCE_SYNC_INTERVAL_MS,
      'syncOxyFileReferences',
    );

    await upsert(
      PERIODIC_REMOTE_GRAPH_MIRROR,
      REMOTE_GRAPH_MIRROR_INTERVAL_MS,
      'syncRemoteGraphMirror',
    );

    if (instagramGraphConnector.enabled) {
      await upsert(
        PERIODIC_INSTAGRAM_GRAPH_SYNC,
        INSTAGRAM_GRAPH_SYNC_INTERVAL_MS,
        'syncInstagramFollowedAccounts',
      );
    } else {
      // A schedule registered while the connector was on must not outlive it.
      await queue.removeJobScheduler(PERIODIC_INSTAGRAM_GRAPH_SYNC).catch(() => undefined);
    }

    logger.info('Federation repeatable jobs registered');
  }

  /** One drain at a time; a failure is reported and the next tick tries again. */
  private drainTableDeliveries(windowMs?: number): void {
    const term = this.drainTerm;
    if (this.drainingTerm === term) return;
    this.drainingTerm = term;
    void this.drainPendingTableDeliveries(term, windowMs)
      .catch((err) => logger.error('Failed to drain pending table deliveries into BullMQ:', err))
      .finally(() => {
        if (this.drainingTerm === term) this.drainingTerm = null;
      });
  }

  /**
   * Drain any `federation_delivery_queue` rows left in `pending` (written by an
   * older build, or while the queue was unavailable or full) into the BullMQ
   * delivery queue, oldest first, then mark them migrated so a re-run never
   * re-enqueues the same row. Under enforced capacity they are deleted instead,
   * and the first refusal ends the pass: a later row must not overtake it.
   *
   * Idempotency: each row is enqueued with a STABLE jobId derived from its
   * `id`, so even if the process dies between enqueue and mark, re-running the
   * drain maps the same row to the same BullMQ job and BullMQ dedupes it. No
   * pending delivery is dropped.
   */
  private async drainPendingTableDeliveries(term: number, windowMs?: number): Promise<void> {
    const enforced = queueAdmissionMode() === 'enforce';
    const startedAt = Date.now();
    const since = windowMs === undefined ? undefined : new Date(startedAt - windowMs);
    let totalDrained = 0;
    // Whether the pass saw the end of the table with nothing left that it could take.
    let drained = false;

    // Page through pending, not-yet-migrated rows to bound memory.
    while (term === this.drainTerm) {
      const rows = await findUnmigratedDeliveries(DELIVERY_DRAIN_PAGE_SIZE, undefined, since);

      if (rows.length === 0) {
        drained = true;
        break;
      }

      const migratedIds: string[] = [];
      let refused = false;
      let failed = false;
      for (const row of rows) {
        // Leadership lost: the next leader drains the rest.
        if (term !== this.drainTerm) break;
        const jobId = `delivery:migrated:${row.id}`;
        const outcome = await enqueueDeliveryWithJobId(
          {
            activityJson: row.activityJson,
            targetInbox: row.targetInbox,
            senderOxyUserId: row.senderOxyUserId,
          },
          jobId,
        ).catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.warn('[FedDeliver] drain enqueue failed', {
            error: message,
          });
          return 'unavailable' as const;
        });

        if (outcome === 'queued') {
          migratedIds.push(row.id);
        } else if (outcome === 'unavailable') {
          failed = true;
        } else if (outcome !== 'payload-size') {
          // Data no job may carry would block the rows behind it for good; any
          // other refusal is room that has to appear first.
          refused = true;
          break;
        }
      }

      if (migratedIds.length > 0) {
        await (enforced ? deleteMigratedDeliveries : markDeliveriesMigrated)(migratedIds);
        totalDrained += migratedIds.length;
      }

      // Nothing in this page could be taken: stop rather than read it again.
      if (refused || migratedIds.length === 0) break;

      // Last partial page → done.
      if (rows.length < DELIVERY_DRAIN_PAGE_SIZE) {
        drained = !failed;
        break;
      }
    }

    if (enforced && drained && term === this.drainTerm) {
      const queue = getDeliveryQueue();
      if (queue) await settleDeliveryOverflow(queue, startedAt - DELIVERY_OVERFLOW_SETTLE_MS);
    }

    if (totalDrained > 0) {
      logger.info(`[FedDeliver] drained ${totalDrained} pending table deliveries into BullMQ`);
    }
  }

  stop(): void {
    // Queue mode: remove the repeatable-job schedules so no new periodic jobs
    // are produced after this task steps down. Existing in-flight jobs are owned
    // by BullMQ and finish on whichever worker holds them.
    if (this.usingQueue) {
      this.usingQueue = false;
      this.drainTerm += 1;
      if (this.deliveryDrainInterval) {
        clearInterval(this.deliveryDrainInterval);
        this.deliveryDrainInterval = null;
      }
      void this.removeRepeatableJobs().catch((err) =>
        logger.error('Failed to remove federation repeatable jobs:', err),
      );
      logger.info('Federation job scheduler stopped (BullMQ queue mode)');
      return;
    }

    if (this.actorRefreshInterval) {
      clearInterval(this.actorRefreshInterval);
      this.actorRefreshInterval = null;
    }
    if (this.deliveryRetryInterval) {
      clearInterval(this.deliveryRetryInterval);
      this.deliveryRetryInterval = null;
    }
    if (this.outboxSyncInterval) {
      clearInterval(this.outboxSyncInterval);
      this.outboxSyncInterval = null;
    }
    if (this.outboxBackfillInterval) {
      clearInterval(this.outboxBackfillInterval);
      this.outboxBackfillInterval = null;
    }
    if (this.mediaCacheWorkerInterval) {
      clearInterval(this.mediaCacheWorkerInterval);
      this.mediaCacheWorkerInterval = null;
    }
    if (this.mediaCacheEvictionInterval) {
      clearInterval(this.mediaCacheEvictionInterval);
      this.mediaCacheEvictionInterval = null;
    }
    if (this.interestScoresInterval) {
      clearInterval(this.interestScoresInterval);
      this.interestScoresInterval = null;
    }
    if (this.endorsementOutboxInterval) {
      clearInterval(this.endorsementOutboxInterval);
      this.endorsementOutboxInterval = null;
    }
    if (this.affinityEventsInterval) {
      clearInterval(this.affinityEventsInterval);
      this.affinityEventsInterval = null;
    }
    if (this.instagramGraphSyncInterval) {
      clearInterval(this.instagramGraphSyncInterval);
      this.instagramGraphSyncInterval = null;
    }
    if (this.federatedMediaDeletionsInterval) {
      clearInterval(this.federatedMediaDeletionsInterval);
      this.federatedMediaDeletionsInterval = null;
    }
    if (this.oxyMediaChangeSyncInterval) {
      clearInterval(this.oxyMediaChangeSyncInterval);
      this.oxyMediaChangeSyncInterval = null;
    }
    if (this.oxyFileReferenceSyncInterval) {
      clearInterval(this.oxyFileReferenceSyncInterval);
      this.oxyFileReferenceSyncInterval = null;
    }
    if (this.remoteGraphMirrorInterval) {
      clearInterval(this.remoteGraphMirrorInterval);
      this.remoteGraphMirrorInterval = null;
    }
    if (this.federatedBannerMirrorsInterval) {
      clearInterval(this.federatedBannerMirrorsInterval);
      this.federatedBannerMirrorsInterval = null;
    }
    if (this.initialSyncTimeout) {
      clearTimeout(this.initialSyncTimeout);
      this.initialSyncTimeout = null;
    }
    logger.info('Federation job scheduler stopped');
  }

  /**
   * Remove the BullMQ repeatable-job schedules registered by this leader. Safe
   * to call when a scheduler was never registered (missing ids are ignored).
   */
  private async removeRepeatableJobs(): Promise<void> {
    const queue = getPeriodicQueue();
    if (!queue) return;

    const ids = [
      PERIODIC_REFRESH_STALE_ACTORS,
      PERIODIC_SYNC_FOLLOWED_OUTBOX,
      PERIODIC_RECENT_OUTBOX_BACKFILL,
      PERIODIC_MEDIA_CACHE_WORKER,
      PERIODIC_MEDIA_CACHE_EVICTION,
      PERIODIC_COMPUTE_INTEREST_SCORES,
      PERIODIC_FLUSH_ENDORSEMENT_OUTBOX,
      PERIODIC_FLUSH_AFFINITY_EVENTS,
      PERIODIC_INSTAGRAM_GRAPH_SYNC,
      PERIODIC_FEDERATED_MEDIA_DELETIONS,
      PERIODIC_FEDERATED_BANNER_MIRRORS,
      PERIODIC_OXY_FILE_REFERENCE_SYNC,
      PERIODIC_OXY_MEDIA_CHANGE_SYNC,
    ];

    await Promise.allSettled(ids.map((id) => queue.removeJobScheduler(id)));
    logger.info('Federation repeatable jobs removed');
  }

  /**
   * Refresh stale (>24h) actor profiles so their avatar/banner/display name stay
   * current. Serves the actors local users follow first, then remote followers and
   * any actor that has been resolved/viewed locally (i.e. has an oxyUserId, meaning
   * a Mention user can land on its profile). An ActivityPub refresh FORCES the
   * avatar, so Oxy re-downloads and replaces it, and the banner is re-synced as
   * part of the full fetch; a Bluesky one is its profile read.
   *
   * An account whose refresh fails waits, longer each time
   * (`actorRefreshBackoff.ts`), so the dead ones do not fill every batch.
   *
   * Public so the BullMQ periodic worker can invoke it; also called by the
   * legacy in-process interval path.
   */
  async refreshStaleActors(): Promise<void> {
    const staleThreshold = new Date(Date.now() - ACTOR_STALE_MS);

    const [followedUris, followerUris, waitingUris] = await Promise.all([
      distinctRemoteActorUris({ direction: 'outbound', statuses: ['accepted'] }),
      distinctRemoteActorUris({ direction: 'inbound', statuses: ['accepted'] }),
      actorsAwaitingRetry(),
    ]);

    // Batched to avoid fan-out storms.
    const staleActors = await findStaleActorsForRefresh(
      staleThreshold,
      followedUris,
      ACTOR_REFRESH_BATCH_SIZE,
      { followerUris, excludeUris: waitingUris, skipAtproto: !atprotoConnector.enabled },
    );

    if (staleActors.length === 0) return;

    logger.info(
      `[FedSync] Refreshing ${staleActors.length} stale actor profiles (forcing avatar refresh)`,
    );

    // Bounded concurrency to avoid overwhelming remote servers.
    const CONCURRENCY = 3;
    let failed = 0;
    for (let i = 0; i < staleActors.length; i += CONCURRENCY) {
      const batch = staleActors.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (actor) => {
          const refreshed = await this.refreshStaleActor(actor);
          if (!refreshed) failed++;
          await recordActorRefreshAttempt(actor.uri, refreshed);
        }),
      );
    }
    logger.info('[FedSync] actor refresh completed', {
      attempted: staleActors.length,
      failed,
      waiting: waitingUris.length,
    });
  }

  /** Re-read one profile through its own protocol. Whether it was stored. */
  private async refreshStaleActor(actor: StaleActorRef): Promise<boolean> {
    try {
      if (actor.protocol === 'atproto') {
        return Boolean((await atprotoConnector.fetchProfile(actor.uri))?.oxyUserId);
      }
      // forceAvatarRefresh=true → Oxy re-downloads/replaces the avatar.
      const stored = await activityPubConnector.fetchRemoteActor(actor.uri, true, actor.acct);
      // A document stored under ANOTHER URI leaves this row as stale as before.
      return stored?.uri === actor.uri;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.debug('[FedSync] failed to refresh actor', { error: message });
      return false;
    }
  }

  /**
   * Pull new posts from each remotely-followed actor: the outbox of every
   * followed ActivityPub actor (catching up on posts inbox push delivery missed),
   * and the author feed of each followed Bluesky account that is due
   * (`connectors/atproto/accountSync.ts`).
   *
   * Public so the BullMQ periodic worker can invoke it.
   */
  async syncFollowedActorsPosts(): Promise<void> {
    if (this.isSyncFollowedActorsPostsRunning) {
      logger.debug('[FedSync] syncFollowedActorsPosts already running, skipping');
      return;
    }
    this.isSyncFollowedActorsPostsRunning = true;
    try {
      // One network's failure must not cost the other its sync.
      const [activityPub, atproto] = await Promise.allSettled([
        this.syncFollowedActivityPubOutboxes(),
        atprotoConnector.syncFollowedAccounts(),
      ]);
      if (activityPub.status === 'rejected') {
        logger.error('[FedSync] followed outbox sync failed:', activityPub.reason);
      }
      if (atproto.status === 'rejected') {
        logger.error('[FedSync] followed Bluesky account sync failed:', atproto.reason);
      }
    } finally {
      this.isSyncFollowedActorsPostsRunning = false;
    }
  }

  /**
   * Read followed actors' outboxes. With the poll backoff enforced, an account
   * the inbox demonstrably delivers waits longer between reads
   * (`connectors/activitypub/followedPollSchedule.ts`); in `shadow` everyone is
   * still read every tick and the log counts the reads that would have waited,
   * and the posts push missed among them.
   */
  private async syncFollowedActivityPubOutboxes(): Promise<void> {
    const followedActorUris = await distinctRemoteActorUris({
      direction: 'outbound',
      statuses: ['accepted'],
    });

    if (followedActorUris.length === 0) return;

    const mode = config.federation.followedPollBackoff;
    // The tick's own time: a wait measured from it lands on a later tick.
    const now = Date.now();
    const plans =
      mode === 'off'
        ? new Map<string, FollowedPollPlan>()
        : await planFollowedPolls(followedActorUris, now);
    const waiting = followedActorUris.filter((uri) => plans.get(uri)?.due === false);
    const skipped = new Set(mode === 'enforce' ? waiting : []);

    // `{ outboxUrl: { $ne: null } }` becomes `outbox_url IS NOT NULL` — the
    // total predicate. `<> null` would be NULL for every row and select none.
    const actors = await findActorsWithOutboxByUris(
      followedActorUris.filter((uri) => !skipped.has(uri)),
    );

    let missed = 0;
    if (actors.length > 0) {
      logger.info(`[FedSync] Syncing outbox posts for ${actors.length} followed actors`);
    }

    // Bounded concurrency to avoid overwhelming remote servers
    const CONCURRENCY = 3;
    for (let i = 0; i < actors.length; i += CONCURRENCY) {
      const batch = actors.slice(i, i + CONCURRENCY);
      await Promise.allSettled(
        batch.map(async (actor) => {
          try {
            if (await this.readFollowedOutbox(actor, plans.get(actor.uri), now)) missed++;
          } catch (err) {
            logger.debug('[FedSync] outbox sync failed', err);
          }
        }),
      );
    }

    if (mode !== 'off') {
      // A log line, not a counter: Mention's Prometheus counters are not scraped.
      logger.info('[FedSync] followed poll backoff', {
        mode,
        followed: followedActorUris.length,
        read: actors.length,
        waiting: waiting.length,
        missed,
      });
    }
  }

  /**
   * One followed actor's read, and what it means for the next one.
   *
   * @returns whether a wait (honoured or only counted) had let a post through
   *   that push should have delivered.
   */
  private async readFollowedOutbox(
    actor: OutboxSyncActorRef,
    plan: FollowedPollPlan | undefined,
    now: number,
  ): Promise<boolean> {
    const { catchUpLimit, dueSlackMs, minPollIntervalMs, missGraceMs } =
      MtnConfig.federation.followedPollBackoff.activityPub;
    // After a wait, one page may not reach back to the previous read: this one
    // pages until it does. Decided before reading, since the posts push missed
    // can sit under newer ones it delivered.
    const waitedSince =
      config.federation.followedPollBackoff === 'enforce' &&
      plan?.state &&
      now - plan.state.readAt > minPollIntervalMs + dueSlackMs
        ? plan.state.readAt
        : undefined;
    const result = await activityPubConnector.syncOutboxPostsDetailed(actor, {
      importReason: 'followed_outbox',
      ...(waitedSince === undefined
        ? { limit: FOLLOWED_OUTBOX_LIMIT }
        : { limit: catchUpLimit, readBackTo: new Date(waitedSince - missGraceMs) }),
    });
    if (!plan) return false;
    const poll = {
      failed: !result.shouldStampCooldown,
      publishedAt: result.importedPublishedAt ?? [],
    };
    const missed = missedByPush(plan, poll, now);
    // A read `shadow` made during a wait is one `enforce` would not have: it
    // moves the schedule only when it found something missed.
    if (plan.due || missed) await recordFollowedPoll(plan, poll, now);
    return missed && (plan.state?.intervalMs ?? 0) > minPollIntervalMs;
  }

  /**
   * Backfill the recent historical window for resolved federated actors.
   *
   * This is intentionally separate from `syncFollowedActorsPosts()`:
   * - the followed sync always checks the latest page for new content;
   * - this job advances an opaque ActivityPub cursor until the 100 most recent
   *   importable activities have been inspected, then stops for that actor;
   * - the Bluesky half pages an account's author feed back to its own cap
   *   (`advanceAtprotoHistoryBackfills`).
   *
   * Public so the BullMQ periodic worker can invoke it.
   */
  async syncRecentOutboxBackfills(): Promise<void> {
    if (this.isSyncRecentOutboxBackfillsRunning) {
      logger.debug('[FedSync] syncRecentOutboxBackfills already running, skipping');
      return;
    }

    this.isSyncRecentOutboxBackfillsRunning = true;
    try {
      // One network's failure must not cost the other its backfill.
      const [activityPub, atproto] = await Promise.allSettled([
        this.advanceActivityPubOutboxBackfills(),
        atprotoConnector.advanceHistoryBackfills(),
      ]);
      if (activityPub.status === 'rejected') {
        logger.error('[FedSync] recent outbox backfill failed:', activityPub.reason);
      }
      if (atproto.status === 'rejected') {
        logger.error('[FedSync] Bluesky history backfill failed:', atproto.reason);
      }
    } finally {
      this.isSyncRecentOutboxBackfillsRunning = false;
    }
  }

  private async advanceActivityPubOutboxBackfills(): Promise<void> {
    // Followed accounts first, in a share of their own: a follow asks for the
    // account's history, whatever discovery had decided, and the general walk
    // would reach it only after every account that never ran.
    const followed = await findFollowedBackfillCandidates(new Date(), {
      fullLimit: OUTBOX_RECENT_BACKFILL_LIMIT,
      raceMarginMs: OUTBOX_RECENT_BACKFILL_LOCK_MS,
      limit: OUTBOX_FOLLOWED_BACKFILL_BATCH_SIZE,
    });
    if (followed.length > 0) {
      logger.info('[FedSync] advancing followed backfills', { count: followed.length });
    }
    for (const actor of followed) {
      await this.runRecentOutboxBackfillForActor(actor, { followedShare: true });
    }

    const walked = new Set(followed.map((actor) => actor.id));
    const now = new Date();
    const budget = OUTBOX_RECENT_BACKFILL_ACTOR_BATCH_SIZE;
    const shortlist = config.federation.discoveryAdmission === 'enforce' ? budget * 3 : budget;
    const candidates = await findOutboxBackfillCandidates(now, shortlist);
    const actors = await discoveryBatch(
      candidates.filter((actor) => !walked.has(actor.id)),
      budget,
    );

    if (actors.length === 0) return;

    logger.info(`[FedSync] Advancing recent outbox backfill for ${actors.length} actors`);

    for (const actor of actors) {
      await this.runRecentOutboxBackfillForActor(actor);
    }
  }

  /**
   * One run of one actor's walk.
   *
   * In the followed share it never writes `pending` or `failed`: an empty profile
   * polls for a `pending` walk, so a walk reopened by a follow keeps `complete`
   * (a saved cursor says it is under way) and an unfinished one keeps the status
   * it had, until the walk ends. A build without the followed share leaves such a
   * row alone, or resumes it from its cursor.
   */
  private async runRecentOutboxBackfillForActor(
    actor: OutboxBackfillCandidate,
    { followedShare = false }: { followedShare?: boolean } = {},
  ): Promise<void> {
    const outboxUrl = actor.outboxUrl;
    if (!outboxUrl) return;

    const previousState = actor.outboxBackfill;
    const outboxChanged = Boolean(
      previousState?.outboxUrl && previousState.outboxUrl !== outboxUrl,
    );
    const finishedBefore = previousState?.status === 'complete';
    // Read from the newest post: a moved outbox, and a finished walk a follow reopens.
    const restart = outboxChanged || (followedShare && finishedBefore && !previousState?.cursorUrl);
    const previousProcessedCount = restart ? 0 : Math.max(0, previousState?.processedCount ?? 0);
    const previousImportedCount = restart ? 0 : Math.max(0, previousState?.importedCount ?? 0);
    const previousExistingCount = restart ? 0 : Math.max(0, previousState?.existingCount ?? 0);
    const previousPageCount = restart ? 0 : Math.max(0, previousState?.pageCount ?? 0);

    // Which accounts discovery copies, and how much of them (importAdmission.ts).
    // In `shadow` the decision is only counted; `off` is the old behaviour.
    const mode = config.federation.discoveryAdmission;
    const followedLocally = await existsFollow({
      remoteActorUri: actor.uri,
      direction: 'outbound',
      statuses: ['accepted'],
    });
    // Unfollowed since it was selected: the general walk's again.
    if (followedShare && !followedLocally) return;
    const admission = discoveryAdmission({
      followedLocally,
      actorUri: actor.uri,
      fullLimit: OUTBOX_RECENT_BACKFILL_LIMIT,
    });
    if (mode !== 'off' && (admission.skip || admission.limit < OUTBOX_RECENT_BACKFILL_LIMIT)) {
      // A log line, not a counter: Mention's Prometheus counters are not scraped.
      logger.info('[FedSync] discovery admission', {
        decision: admission.skip ? 'skip-actor' : 'probation-cap',
        mode,
      });
    }
    const enforced = mode === 'enforce';
    const backfillLimit = enforced ? admission.limit : OUTBOX_RECENT_BACKFILL_LIMIT;

    // A skipped account leaves the walk for good (`complete` is what the
    // candidate query excludes), exactly like one that reached its limit.
    if (enforced && admission.skip) {
      await updateOutboxBackfill(actor.id, {
        status: 'complete',
        outboxUrl,
        completedAt: new Date(),
        cursorUrl: null,
        lockedUntil: null,
        lastError: null,
      });
      return;
    }

    if (!restart && previousProcessedCount >= backfillLimit) {
      await updateOutboxBackfill(actor.id, {
        status: 'complete',
        outboxUrl,
        processedCount: backfillLimit,
        completedAt: new Date(),
        cursorUrl: null,
        lockedUntil: null,
        lastError: null,
      });
      return;
    }

    const now = new Date();
    const lockUntil = new Date(now.getTime() + OUTBOX_RECENT_BACKFILL_LOCK_MS);
    const claimPatch: OutboxBackfillPatch = {
      ...(followedShare ? {} : { status: 'pending' }),
      outboxUrl,
      lockedUntil: lockUntil,
      lastRunAt: now,
      lastError: null,
    };

    // A `pending` left from the outbox it moved from would now count for this one.
    if (followedShare && outboxChanged && previousState?.status === 'pending') {
      claimPatch.status = null;
    }

    // The remote MOVED its outbox: the stored counters describe a collection
    // that no longer exists, so the whole cursor is reset rather than resumed.
    // A reopened walk resets the same way.
    if (restart) {
      claimPatch.cursorItemOffset = 0;
      claimPatch.processedCount = 0;
      claimPatch.importedCount = 0;
      claimPatch.existingCount = 0;
      claimPatch.pageCount = 0;
      claimPatch.cursorUrl = null;
      claimPatch.completedAt = null;
    }

    // Re-tests the lock inside the UPDATE, so two schedulers that selected the
    // same actor cannot both proceed.
    const claimed = await claimOutboxBackfill(actor.id, now, claimPatch);
    if (!claimed) return;

    const remaining = Math.max(0, backfillLimit - previousProcessedCount);
    const result = await activityPubConnector.syncOutboxPostsDetailed(
      {
        uri: actor.uri,
        acct: actor.acct,
        outboxUrl,
        oxyUserId: actor.oxyUserId,
      },
      {
        limit: Math.min(OUTBOX_RECENT_BACKFILL_BATCH_SIZE, remaining),
        importReason: 'discovery_backfill',
        filterContent: admission.filterContent,
        maxPages: OUTBOX_RECENT_BACKFILL_MAX_PAGES_PER_RUN,
        startPageUrl: restart ? undefined : previousState?.cursorUrl,
        startItemOffset: restart ? 0 : (previousState?.cursorItemOffset ?? 0),
      },
    );

    const processedDelta = result.candidateCount ?? 0;
    const processedCount = Math.min(backfillLimit, previousProcessedCount + processedDelta);
    const importedCount =
      previousImportedCount + (result.newPostCount ?? 0) + (result.importedBoostCount ?? 0);
    const existingCount = previousExistingCount + (result.existingCount ?? 0);
    const pageCount = previousPageCount + (result.pagesFetched ?? 0);

    // The lease is released and the error cleared in every branch; the failure
    // branch then re-sets `lastError`, which is why it is written LAST rather
    // than conditionally omitted from the base patch.
    const patch: OutboxBackfillPatch = {
      outboxUrl,
      processedCount,
      importedCount,
      existingCount,
      pageCount,
      lastRunAt: new Date(),
      lockedUntil: null,
      lastError: null,
    };

    if (isPermanentlyUnavailableOutboxReason(result.reason)) {
      // A reopened walk that cannot go on is simply over; the actor stays `complete`.
      if (!(followedShare && finishedBefore)) patch.status = 'unavailable';
      patch.completedAt = new Date();
      patch.cursorUrl = null;
    } else if (!result.shouldStampCooldown) {
      if (!followedShare) patch.status = 'failed';
      patch.lastError = result.reason ?? 'unknown';
    } else if (processedCount >= backfillLimit || result.reachedEnd || !result.nextCursor) {
      patch.status = 'complete';
      patch.completedAt = new Date();
      patch.cursorUrl = null;
    } else {
      if (!followedShare) patch.status = 'pending';
      patch.cursorUrl = result.nextCursor.url;
      patch.cursorItemOffset = result.nextCursor.itemOffset;
      patch.completedAt = null;
    }

    await updateOutboxBackfill(actor.id, patch);
    logger.info('[FedSync] recent backfill completed', {
      status: String(patch.status ?? previousState?.status ?? 'unstarted'),
      followedShare,
      processedCount,
      processingLimit: backfillLimit,
      importedCount,
      existingCount,
    });
  }

  /**
   * Retry pending deliveries whose nextAttemptAt has passed.
   */
  private async retryFailedDeliveries(): Promise<void> {
    if (this.isRetryFailedDeliveriesRunning) {
      logger.debug('retryFailedDeliveries already running, skipping');
      return;
    }
    this.isRetryFailedDeliveriesRunning = true;
    try {
      const now = new Date();

      // Larger batches to avoid backlog.
      const pending = await findDueDeliveries(now, 200);

      if (pending.length === 0) return;

      logger.debug(`Retrying ${pending.length} pending deliveries`);

      // Resolve every distinct sender in ONE batched round-trip rather than a
      // per-delivery getUserById (up to 200 deliveries, with duplicate senders
      // re-fetched). Uses the service-authed Oxy client — the process-wide
      // request-auth client is unauthenticated and is reserved for
      // validating INCOMING request tokens (`oxy.auth()`), so a bulk resolve on
      // it returns nothing.
      const uniqueSenderIds = [...new Set(pending.map((d) => d.senderOxyUserId))];
      const senders = new Map<string, User>();
      try {
        const { found: resolved } = await lookupOxyUsers(
          uniqueSenderIds,
          'federation.delivery_senders',
        );
        for (const sender of resolved) {
          if (sender?.id) senders.set(sender.id, sender);
        }
      } catch (err) {
        logger.warn('[FedSync] Failed to batch-resolve delivery senders:', err);
      }
      // A sender Oxy no longer resolves may be an ERASED account whose queued
      // Deletes still have to go out; the erasure ledger keeps its handle for
      // exactly that (see `resolveSenderUsername` in queue/workers.ts).
      const erasedSenders = await findErasedAccountUsernames(
        uniqueSenderIds.filter((id) => !senders.get(id)?.username),
      );

      for (const delivery of pending) {
        try {
          // Need the sender's username to sign the request.
          const username =
            senders.get(delivery.senderOxyUserId)?.username ??
            erasedSenders.get(delivery.senderOxyUserId);
          if (!username) {
            await recordDeliveryAttempt(delivery.id, {
              status: 'failed',
              error: 'Sender user not found',
            });
            continue;
          }

          const success = await activityPubConnector.deliverActivity(
            delivery.activityJson,
            delivery.targetInbox,
            delivery.senderOxyUserId,
            username,
          );

          if (success) {
            // `error` is deliberately not cleared: a delivered row has always
            // kept whatever a prior failed attempt left there. Clearing it here
            // would be a behaviour change.
            await recordDeliveryAttempt(delivery.id, {
              status: 'delivered',
              lastAttemptAt: now,
            });
          } else {
            const nextAttempt = getNextRetryTime(delivery.attempts + 1);
            if (!nextAttempt) {
              await recordDeliveryAttempt(delivery.id, {
                status: 'failed',
                lastAttemptAt: now,
                error: 'Max retries exceeded',
              });
            } else {
              await recordDeliveryAttempt(delivery.id, {
                lastAttemptAt: now,
                nextAttemptAt: nextAttempt,
                incrementAttempts: true,
              });
            }
          }
        } catch (err) {
          logger.debug('Delivery retry failed', err);
          const nextAttempt =
            err instanceof DeliveryAuthorizationDeniedError
              ? null
              : getNextRetryTime(delivery.attempts + 1);
          await recordDeliveryAttempt(delivery.id, {
            lastAttemptAt: now,
            error: err instanceof Error ? err.message : String(err),
            incrementAttempts: true,
            ...(nextAttempt ? { nextAttemptAt: nextAttempt } : { status: 'failed' }),
          });
        }
      }
    } finally {
      this.isRetryFailedDeliveriesRunning = false;
    }
  }

  /**
   * Drain pending federated-media cache jobs. No-ops when the cache write side
   * is disabled (Oxy service-client upload capability is blocked upstream).
   *
   * Public so the BullMQ periodic worker can invoke it.
   */
  async runMediaCacheWorker(): Promise<void> {
    if (this.isMediaCacheWorkerRunning) {
      logger.debug('[MediaCache] worker already running, skipping');
      return;
    }
    this.isMediaCacheWorkerRunning = true;
    try {
      const [cache, repair] = await Promise.allSettled([
        runCacheWorkerOnce(),
        atprotoConnector.repairCachedVideo(),
      ]);
      if (repair.status === 'rejected') {
        logger.warn('[Atproto] Cached video repair sweep failed', repair.reason);
      }
      if (cache.status === 'rejected') throw cache.reason;
      // What ingestion could not copy, the cache now holds: the posts showing it
      // become native from that copy.
      await copyPostsShowing(cache.value);
    } finally {
      this.isMediaCacheWorkerRunning = false;
    }
  }

  /**
   * Evict idle cached media from Oxy S3 past the activity TTL. No-ops when the
   * cache write side is disabled (Oxy service-client delete is blocked upstream).
   *
   * Public so the BullMQ periodic worker can invoke it.
   */
  async runMediaCacheEviction(): Promise<void> {
    if (this.isMediaCacheEvictionRunning) {
      logger.debug('[MediaCache] eviction already running, skipping');
      return;
    }
    this.isMediaCacheEvictionRunning = true;
    try {
      await runEvictionOnce();
    } finally {
      this.isMediaCacheEvictionRunning = false;
    }
  }

  /**
   * Recompute per-author interest scores from recent engagement and push the
   * deltas to Oxy's recommendation graph. No-ops when there is nothing to score.
   *
   * Public so the BullMQ periodic worker can invoke it; also called by the
   * legacy in-process interval path.
   */
  async computeInterestScores(): Promise<void> {
    if (this.isComputeInterestScoresRunning) {
      logger.debug('[InterestScore] recompute already running, skipping');
      return;
    }
    this.isComputeInterestScoresRunning = true;
    try {
      // Gated on the last COMPLETED run, not on this timer: every leader
      // re-registers the schedule, and BullMQ runs a newly upserted scheduler
      // at once (#1166).
      await interestScoreService.runIfDue(COMPUTE_INTEREST_SCORES_INTERVAL_MS);
    } finally {
      this.isComputeInterestScoresRunning = false;
    }
  }

  /**
   * Drain pending endorsement-outbox rows (re-syncing each scope's current
   * member set to Oxy). The safety net for membership pushes that failed their
   * immediate attempt. No-ops when the outbox is empty.
   *
   * Public so the BullMQ periodic worker can invoke it; also called by the
   * legacy in-process interval path.
   */
  async flushEndorsementOutbox(): Promise<void> {
    if (this.isFlushEndorsementOutboxRunning) {
      logger.debug('[EndorsementSignal] flush already running, skipping');
      return;
    }
    this.isFlushEndorsementOutboxRunning = true;
    try {
      await endorsementSignalService.flushOutbox();
    } finally {
      this.isFlushEndorsementOutboxRunning = false;
    }
  }

  /**
   * Drain the buffered interaction-affinity events (Redis list) and push a batch
   * to Oxy's recommendation affinity graph. No-ops when Redis is unavailable or
   * the buffer is empty. Best-effort — a push failure re-buffers a bounded
   * amount inside the service and the next tick retries.
   *
   * Public so the BullMQ periodic worker can invoke it; also called by the
   * legacy in-process interval path.
   */
  async flushAffinityEvents(): Promise<void> {
    if (this.isFlushAffinityEventsRunning) {
      logger.debug('[AffinityEvent] flush already running, skipping');
      return;
    }
    this.isFlushAffinityEventsRunning = true;
    try {
      await affinityEventService.drainOnce();
    } finally {
      this.isFlushAffinityEventsRunning = false;
    }
  }

  /** Mirror due federated banners (`services/federation/federatedBannerMirror.ts`). */
  async runFederatedBannerMirrors(): Promise<void> {
    if (this.isFederatedBannerMirrorsRunning) return;
    this.isFederatedBannerMirrorsRunning = true;
    try {
      await runFederatedBannerMirrors();
    } finally {
      this.isFederatedBannerMirrorsRunning = false;
    }
  }

  /** Drain the federated-media deletion outbox (`services/media/mediaCache/federatedMediaDeletion.ts`). */
  async drainFederatedMediaDeletions(): Promise<void> {
    if (this.isFederatedMediaDeletionsRunning) return;
    this.isFederatedMediaDeletionsRunning = true;
    try {
      await drainFederatedMediaDeletions();
    } finally {
      this.isFederatedMediaDeletionsRunning = false;
    }
  }

  /** Drain the Oxy file-reference outbox (`services/media/oxyFiles/fileReferenceSync.ts`). */
  async syncOxyMediaChanges(): Promise<void> {
    if (this.isOxyMediaChangeSyncRunning) return;
    this.isOxyMediaChangeSyncRunning = true;
    try {
      await syncMediaChanges();
    } finally {
      this.isOxyMediaChangeSyncRunning = false;
    }
  }

  async syncOxyFileReferences(): Promise<void> {
    if (this.isOxyFileReferenceSyncRunning) return;
    this.isOxyFileReferenceSyncRunning = true;
    try {
      await drainFileReferenceSync();
    } finally {
      this.isOxyFileReferenceSyncRunning = false;
    }
  }

  /**
   * Re-crawl the follow graphs of accounts local users follow, and expire mirrored
   * edges whose other end never became an account here (`connectors/remoteGraphMirror.ts`).
   */
  async syncRemoteGraphMirror(): Promise<void> {
    if (this.isRemoteGraphMirrorRunning) return;
    this.isRemoteGraphMirrorRunning = true;
    try {
      await syncRemoteGraphMirror();
    } finally {
      this.isRemoteGraphMirrorRunning = false;
    }
  }

  /**
   * Pull new posts of followed Instagram-identity accounts through the Graph
   * API (budget-aware, small batches — see `connectors/instagram/sync.ts`).
   * A no-op while the connector is not configured.
   */
  async syncInstagramFollowedAccounts(): Promise<void> {
    if (!instagramGraphConnector.enabled) return;
    if (this.isInstagramGraphSyncRunning) {
      logger.debug('[instagram] periodic sync already running, skipping');
      return;
    }
    this.isInstagramGraphSyncRunning = true;
    try {
      await instagramGraphConnector.syncFollowedAccounts();
    } finally {
      this.isInstagramGraphSyncRunning = false;
    }
  }
}

export const federationJobScheduler = new FederationJobScheduler();
export default federationJobScheduler;
