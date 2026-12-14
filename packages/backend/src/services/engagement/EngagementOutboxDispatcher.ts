import { asc, eq, sql } from 'drizzle-orm';
import type { PostAuthorshipEntry } from '@mention/shared-types';
import { federateAsResolvedActorAndWait } from '../../connectors/outboundFederation';
import { getDb } from '../../db/postgres';
import { postAuthorships } from '../../db/schema/postContent';
import {
  dispatchEngagementOutbox,
  type EngagementOutboxEffect,
  type EngagementOutboxEvent,
  type EngagementOutboxHandlerContext,
} from './EngagementOutboxService';
import { reportEngagementOutboxBacklog } from './engagementOutboxBacklog';
import { createPostAuthorNotificationsStrict } from '../../utils/notificationUtils';
import { logger } from '../../utils/logger';

const DISPATCH_INTERVAL_MS = 1_000;
/** How often the dispatcher reports how far behind it is. */
export const BACKLOG_REPORT_INTERVAL_MS = 60_000;
const DISPATCH_BATCH_SIZE = 100;

/**
 * The post's authorship, read at DELIVERY time.
 *
 * `engagement_outbox` carries no `postAuthorship` snapshot: it is
 * reconstructible from `post_authorships`, which is the authority the rest of
 * the codebase already reads.
 *
 * This is intended. A collaborator who accepted between the like and its
 * delivery receives the notification, and one who was removed does not — where
 * a snapshot would answer with the membership as it stood seconds earlier.
 * Neither answer is more correct in the abstract; this one cannot go stale, and
 * it cannot disagree with the byline the reader sees on the post.
 *
 * Ordered owner-first, then by user id, matching `buildAuthorship`; a child
 * table has no inherent order, so this gives the familiar shape and makes the result deterministic. It is NOT load-bearing:
 * `getNotificationRecipients` finds the owner by predicate, never by position.
 */
async function loadPostAuthorship(postId: string): Promise<PostAuthorshipEntry[]> {
  const rows = await getDb()
    .select({
      oxyUserId: postAuthorships.oxyUserId,
      role: postAuthorships.role,
      status: postAuthorships.status,
      invitedAt: postAuthorships.invitedAt,
      respondedAt: postAuthorships.respondedAt,
    })
    .from(postAuthorships)
    .where(eq(postAuthorships.postId, postId))
    .orderBy(
      sql`case when ${postAuthorships.role} = 'owner' then 0 else 1 end`,
      asc(postAuthorships.oxyUserId),
    );

  return rows.map((row) => ({
    oxyUserId: row.oxyUserId,
    role: row.role,
    status: row.status,
    // `PostAuthorshipEntry` carries these as ISO strings and OMITS them when
    // absent; drizzle hands back `null`, which is not the same thing.
    ...(row.invitedAt ? { invitedAt: row.invitedAt.toISOString() } : {}),
    ...(row.respondedAt ? { respondedAt: row.respondedAt.toISOString() } : {}),
  }));
}

async function deliverFederatedLike(
  event: EngagementOutboxEvent,
  kind: 'post.like' | 'post.unlike',
): Promise<void> {
  if (!event.payload.federationActivityId) return;
  const { actorOxyUserId, postId, relationshipId } = event.payload;
  await federateAsResolvedActorAndWait(
    actorOxyUserId,
    `${kind} outbox ${event.id}`,
    (username) => ({
      kind,
      like: { _id: relationshipId, postId },
      actorOxyUserId,
      actorUsername: username,
    }),
  );
}

/**
 * How old a like may be and still notify its post's authors.
 *
 * `createNotification` stamps the row with the delivery time and sends a push,
 * so a like delivered late arrives as a brand-new "X liked your post". That is
 * right for a like a few minutes or hours behind — the outbox backoff tops out
 * at about seventeen minutes, so any ordinary outage drains well inside this
 * window — and wrong for one held back for days: the post has moved on, and a
 * drained backlog would land on its authors as a burst of stale pushes all at
 * once. Past this age the notification is skipped (and recorded as done); the
 * like itself, its counter and its federation delivery are unaffected.
 */
export const LIKE_NOTIFICATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** A context for callers that track no progress (a direct call, a test). */
const UNTRACKED: EngagementOutboxHandlerContext = {
  async markEffectDone() {},
};

interface EngagementEffect {
  name: EngagementOutboxEffect;
  run: () => Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run an event's side effects INDEPENDENTLY.
 *
 * They used to run in sequence and stop at the first failure, which made each
 * one hostage to the one before it: a delivery that could never succeed kept
 * the effects after it from ever running.
 * Now every effect not yet recorded as done is attempted on every attempt, each
 * success is recorded durably before the next effect starts, and the event is
 * failed — and so retried — only if some effect failed, naming each one. A
 * retry therefore repeats only what did not land.
 */
async function runEffects(
  event: EngagementOutboxEvent,
  context: EngagementOutboxHandlerContext,
  effects: EngagementEffect[],
): Promise<void> {
  const done = new Set(event.completedEffects ?? []);
  const failures: Array<{ name: EngagementOutboxEffect; error: unknown }> = [];
  for (const effect of effects) {
    if (done.has(effect.name)) continue;
    try {
      await effect.run();
      await context.markEffectDone(effect.name);
    } catch (error) {
      failures.push({ name: effect.name, error });
    }
  }
  if (failures.length === 0) return;
  const message = failures
    .map((failure) => `${failure.name}: ${errorMessage(failure.error)}`)
    .join('; ');
  throw new Error(message, { cause: failures[0]?.error });
}

/**
 * Execute every durable engagement side effect. Each downstream identity is
 * deterministic: ActivityPub uses the relation id, and Notification has a
 * unique actor/type/entity index. On top of that, `completed_effects` keeps a
 * retry from repeating an effect that already landed.
 */
export async function handleEngagementOutboxEvent(
  event: EngagementOutboxEvent,
  context: EngagementOutboxHandlerContext = UNTRACKED,
  now: Date = new Date(),
): Promise<void> {
  const { actorOxyUserId, postId, previousValue } = event.payload;

  switch (event.kind) {
    case 'post.like':
      await runEffects(event, context, [
        {
          name: 'notification',
          run: async () => {
            const ageMs = now.getTime() - event.createdAt.getTime();
            if (ageMs > LIKE_NOTIFICATION_MAX_AGE_MS) {
              logger.info('[EngagementOutbox] skipped a stale like notification', {
                eventId: event.id,
                ageHours: Math.floor(ageMs / 3_600_000),
              });
              return;
            }
            await createPostAuthorNotificationsStrict(await loadPostAuthorship(postId), {
              actorId: actorOxyUserId,
              type: 'like',
              entityId: postId,
              entityType: 'post',
            });
          },
        },
        {
          name: 'federation',
          run: () => deliverFederatedLike(event, 'post.like'),
        },
      ]);
      return;

    case 'post.unlike':
      await runEffects(event, context, [
        {
          name: 'federation',
          run: () => deliverFederatedLike(event, 'post.unlike'),
        },
      ]);
      return;

    // Mention has no downvote any more and enqueues neither kind; this drains
    // the rows enqueued before it was retired. Switching from a like must
    // still durably retract the prior ActivityPub Like.
    case 'post.downvote':
      if (previousValue === 1) {
        await runEffects(event, context, [
          {
            name: 'federation',
            run: () => deliverFederatedLike(event, 'post.unlike'),
          },
        ]);
      }
      return;

    case 'post.undownvote':
      return;

    // A save is private and has no cross-network side effect. Saves are no
    // longer enqueued; this drains rows written before that.
    case 'post.save':
    case 'post.unsave':
      return;
  }
}

export class EngagementOutboxDispatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight: Promise<void> | null = null;
  private abortController: AbortController | null = null;
  private running = false;
  private backlogReportedAt = 0;

  start(): void {
    if (this.running) return;
    this.running = true;
    this.abortController = new AbortController();
    void this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, DISPATCH_INTERVAL_MS);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.running = false;
    const controller = this.abortController;
    controller?.abort();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.inFlight;
    if (this.abortController === controller) {
      this.abortController = null;
    }
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    // Beside the dispatch, not after it: a tick stuck on one delivery is the
    // case the report exists to show.
    if (Date.now() - this.backlogReportedAt >= BACKLOG_REPORT_INTERVAL_MS) {
      this.backlogReportedAt = Date.now();
      void reportEngagementOutboxBacklog();
    }
    if (this.inFlight) return this.inFlight;
    const work = dispatchEngagementOutbox({
      handler: handleEngagementOutboxEvent,
      batchSize: DISPATCH_BATCH_SIZE,
      signal: this.abortController?.signal,
    })
      .then(({ processed, failed }) => {
        if (processed > 0 || failed > 0) {
          logger.info('[EngagementOutbox] dispatch batch complete', {
            processed,
            failed,
          });
        }
      })
      .catch((error) => {
        // Claim/database failures happen outside the per-event retry block.
        // Keep the interval alive and avoid an unhandled rejection.
        logger.error('[EngagementOutbox] dispatch tick failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (this.inFlight === work) this.inFlight = null;
      });
    this.inFlight = work;
    return work;
  }
}

export const engagementOutboxDispatcher = new EngagementOutboxDispatcher();
