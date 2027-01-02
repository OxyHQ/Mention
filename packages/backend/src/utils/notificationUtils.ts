import { and, eq, inArray, lt } from 'drizzle-orm';
import {
  isMentionBroadcast,
  MAX_MENTION_NOTIFICATIONS_PER_POST,
} from '@mention/shared-types/mentions';
import { getDb } from '../db/postgres';
import {
  notifications,
  type NOTIFICATION_ENTITY_TYPES,
  type NOTIFICATION_TYPES,
} from '../db/schema/discovery';
import { getServiceOxyClient } from './oxyHelpers';
import { getRuntimeSocketServer } from '../runtime/socketServer';
import {
  formatPushForNotification,
  loadPushTargets,
  sendPushToTokens,
  type PushLookups,
} from './push';
import { logger } from './logger';
import type { PostAuthorshipEntry, PostUser } from '@mention/shared-types';
import { getNotificationRecipients, normalizeAuthorship } from './postAuthorship';
import { resolveKnownUsers } from './knownUsers';
import { toPopulatedActor } from './notificationActor';
import { mapWithConcurrency } from './concurrency';
import { SYSTEM_NOTIFICATION_ACTOR_ID } from '@mention/shared-types/notification';

/**
 * In-flight notification writes per fan-out.
 *
 * Every `createNotification` is an INSERT plus an Oxy actor lookup plus a push,
 * so an unbounded fan-out competes with the request path for both the Postgres
 * pool (`PG_MAX_POOL_SIZE`, 20) and Oxy's per-IP rate limit. Eight matches
 * `DEFAULT_CONCURRENCY` and `PostHydrationService`'s own Oxy fallback pool —
 * the same reasoning, so the same number rather than a second one to keep in
 * step.
 */
const NOTIFICATION_FANOUT_CONCURRENCY = 8;

export interface CreateNotificationData {
  recipientId: string;
  actorId: string;
  /** Derived from the CHECK's own tuple, so the writer cannot drift from it. */
  type: (typeof NOTIFICATION_TYPES)[number];
  entityId: string;
  entityType: (typeof NOTIFICATION_ENTITY_TYPES)[number];
}

/**
 * A notification row exactly as it goes on the wire — the response DTO, the
 * socket payload, and nothing else.
 *
 * `_id` survives the port because the frontend's own contract requires it
 * (`ZRawNotification` in `frontend/types/validation.ts` declares `_id` and
 * `entityId` as required strings), and a port changes no response body. The
 * value is the row's `text` primary key. There is no `__v` — no client reads it
 * and `CONVENTIONS.md` forbids the column.
 */
export interface SerializedNotification {
  _id: string;
  recipientId: string;
  actorId: string;
  type: (typeof NOTIFICATION_TYPES)[number];
  entityId: string;
  entityType: (typeof NOTIFICATION_ENTITY_TYPES)[number];
  read: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** The one row → wire mapping, shared by the writer and the read routes. */
export function serializeNotification(
  row: typeof notifications.$inferSelect,
): SerializedNotification {
  return {
    _id: row.id,
    recipientId: row.recipientId,
    actorId: row.actorId,
    type: row.type,
    entityId: row.entityId,
    entityType: row.entityType,
    read: row.read,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Creates a notification for a user action
 * Handles duplicate prevention and emits real-time events
 *
 * ## The unique index IS the idempotency
 *
 * `notifications_dedup_key` — `(recipient_id, actor_id, type, entity_id)` — is
 * what makes a second like from the same actor on the same post unable to mint a
 * second row. A read-then-write could be passed by two concurrent callers;
 * `ON CONFLICT DO NOTHING` on the same four columns is
 * atomic, so the loser is told it lost instead of raising a duplicate-key error
 * the caller would have had to translate.
 *
 * The conflict target is the COLUMN LIST rather than a bare `onConflictDoNothing()`
 * deliberately: an unqualified form would also swallow a future unique index on
 * this table, silently turning an unrelated constraint into "already notified".
 *
 * Whether a row was INSERTED is what gates the socket emit and the push — a
 * repeated like must not re-notify. `returning()` answers that with no `xmax`
 * trick: an empty result means the row already existed.
 *
 * The self-notification guard moved AHEAD of the dedupe read, because the insert
 * would otherwise create the very row the guard exists to prevent. The order is
 * behaviour-preserving: a self-notification can never have been written, so the
 * dedupe branch was unreachable for exactly these rows.
 */
export const createNotification = async (
  data: CreateNotificationData,
  emitEvent: boolean = true,
  throwOnPersistenceError: boolean = false,
): Promise<void> => {
  await writeNotifications([data], { emitEvent, throwOnPersistenceError });
};

/** Rows per INSERT. Far under Postgres's 65 535 bind-parameter ceiling at 5 per row. */
const NOTIFICATION_INSERT_CHUNK = 500;

const NOTIFICATION_CONFLICT_TARGET = [
  notifications.recipientId,
  notifications.actorId,
  notifications.type,
  notifications.entityId,
];

function dedupKey(
  n: Pick<CreateNotificationData, 'recipientId' | 'actorId' | 'type' | 'entityId'>,
): string {
  return `${n.recipientId}\u0000${n.actorId}\u0000${n.type}\u0000${n.entityId}`;
}

/**
 * Write a fan-out's notifications and deliver the NEW ones — the one path every
 * writer in this module goes through.
 *
 * One multi-row `INSERT … ON CONFLICT DO NOTHING RETURNING` per chunk, rather
 * than a statement per recipient: `RETURNING` names exactly the rows that were
 * inserted, which is the "was this new?" answer the single-row writer read off
 * an empty result, for every recipient at once. The repeats — rows the unique
 * index already held — get their `createdAt` refreshed in one UPDATE per
 * (actor, type, entity), which in a fan-out is almost always a single statement.
 *
 * A chunk is written or refused as a whole. The one-recipient-at-a-time version
 * isolated each recipient's INSERT, but the failures that isolation guarded
 * against — a CHECK violation, a lost connection — are properties of the
 * statement, not of one recipient, so they would have failed every row alike.
 */
async function writeNotifications(
  items: readonly CreateNotificationData[],
  {
    emitEvent = true,
    throwOnPersistenceError = false,
  }: {
    emitEvent?: boolean;
    throwOnPersistenceError?: boolean;
  } = {},
): Promise<void> {
  // Never notify yourself; and one row per dedup key, since the same key twice
  // in one INSERT would only ever insert once anyway.
  const unique = new Map<string, CreateNotificationData>();
  for (const item of items) {
    if (item.actorId === item.recipientId) continue;
    const key = dedupKey(item);
    if (!unique.has(key)) unique.set(key, item);
  }
  // Nor across a block, either way: no row, so no socket emit and no push.
  // Oxy decides each pair for this background lane (`notificationAccessBatch`).
  // An unanswered check still writes the rows — the inbox read re-checks them
  // with the recipient's proof — but delivers nothing live: fail closed.
  const decisions = await notificationDecisions([...unique.values()]);
  if (decisions) {
    for (const [key] of unique) if (!decisions.has(key)) unique.delete(key);
  }
  if (unique.size === 0) return;

  const inserted: (typeof notifications.$inferSelect)[] = [];
  try {
    const db = getDb();
    const all = [...unique.values()];
    for (let i = 0; i < all.length; i += NOTIFICATION_INSERT_CHUNK) {
      const chunk = all.slice(i, i + NOTIFICATION_INSERT_CHUNK);
      const rows = await db
        .insert(notifications)
        .values(
          chunk.map(({ recipientId, actorId, type, entityId, entityType }) => ({
            recipientId,
            actorId,
            type,
            entityId,
            entityType,
          })),
        )
        .onConflictDoNothing({ target: NOTIFICATION_CONFLICT_TARGET })
        .returning();
      inserted.push(...rows);

      const insertedKeys = new Set(rows.map(dedupKey));
      await refreshRepeatedNotifications(chunk.filter((n) => !insertedKeys.has(dedupKey(n))));
    }
  } catch (error) {
    logger.error('[Notifications] Error creating notification:', error);
    if (throwOnPersistenceError) throw error;
    return;
  }

  await deliverNotifications(decisions ? inserted : [], emitEvent);
}

/** Oxy's per-call ceiling for `safety.notificationAccessBatch`. */
const NOTIFICATION_ACCESS_BATCH_MAX = 100;

/**
 * The dedup keys of `items` Oxy lets their actor deliver to their recipient,
 * or `null` when it could not answer. The system actor is not an account, so
 * its notifications are never asked about.
 */
async function notificationDecisions(
  items: readonly CreateNotificationData[],
): Promise<Set<string> | null> {
  const allowed = new Set<string>();
  const asked = items.filter((item) => {
    if (item.actorId !== SYSTEM_NOTIFICATION_ACTOR_ID) return true;
    allowed.add(dedupKey(item));
    return false;
  });
  try {
    for (let index = 0; index < asked.length; index += NOTIFICATION_ACCESS_BATCH_MAX) {
      const chunk = asked.slice(index, index + NOTIFICATION_ACCESS_BATCH_MAX);
      const { items: answers } = await getServiceOxyClient().safety.notificationAccessBatch({
        items: chunk.map((item, position) => ({
          resourceId: String(position),
          actorAccountId: item.actorId,
          recipientAccountId: item.recipientId,
        })),
      });
      for (const answer of answers) {
        const item = chunk[Number(answer.resourceId)];
        if (item && answer.decision.allowed) allowed.add(dedupKey(item));
      }
    }
    return allowed;
  } catch (error) {
    // An ERROR, never a warning: without Oxy's answer the rows are written but no
    // socket event and no push leaves, for every recipient, so the only symptom is
    // that no phone rings (Mention#2930). Oxy answers 403 when this service lacks
    // its reviewed `safety:notification-delivery:v1` capability; the status says which.
    const failure = error as { status?: unknown; code?: unknown; response?: { status?: unknown } };
    logger.error(
      '[Notifications] DELIVERY DECISION UNAVAILABLE: rows written, nothing delivered live',
      {
        count: asked.length,
        status: failure?.status ?? failure?.response?.status,
        code: failure?.code,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return null;
  }
}

/**
 * Already notified: refresh the timestamp so the existing row floats back to the
 * top of the recipient's list, exactly as before. `updated_at` moves with it via
 * the column's own `$onUpdate`. A repeat is not
 * news, so it is neither emitted nor pushed.
 */
async function refreshRepeatedNotifications(
  repeats: readonly CreateNotificationData[],
): Promise<void> {
  if (repeats.length === 0) return;
  const groups = new Map<string, { sample: CreateNotificationData; recipients: string[] }>();
  for (const n of repeats) {
    const key = dedupKey({ ...n, recipientId: '' });
    const group = groups.get(key);
    if (group) group.recipients.push(n.recipientId);
    else groups.set(key, { sample: n, recipients: [n.recipientId] });
  }
  const db = getDb();
  for (const { sample, recipients } of groups.values()) {
    await db
      .update(notifications)
      .set({ createdAt: new Date() })
      .where(
        and(
          inArray(notifications.recipientId, recipients),
          eq(notifications.actorId, sample.actorId),
          eq(notifications.type, sample.type),
          eq(notifications.entityId, sample.entityId),
        ),
      );
  }
}

/**
 * The actor lookups for ONE fan-out: every actor of the batch in one read of
 * the shared user-summary cache ({@link resolveKnownUsers}), made on first
 * use. A fan-out is about one actor (and usually one post), and the socket
 * payload and the push body both need it: without the batch, a post to 200
 * subscribers asked Oxy for its author 400 times. An unresolved actor is
 * `null` — both consumers already degrade to a neutral name.
 */
function createDeliveryLookups(actorIds: readonly string[]): PushLookups & {
  actor(actorId: string): Promise<PostUser | null>;
} {
  let profiles: Promise<Map<string, PostUser>> | undefined;
  return {
    async actor(actorId) {
      profiles ??= resolveKnownUsers(actorIds);
      return (await profiles).get(actorId) ?? null;
    },
  };
}

/**
 * Emit and push the notifications that were just INSERTED (never the repeats).
 *
 * The push targets are read in one query per notification type for the whole
 * fan-out (`loadPushTargets`: devices and settings together), so a recipient with
 * no device — most of them — costs nothing past that query. Best-effort
 * throughout: a failure here never undoes or fails the write.
 */
async function deliverNotifications(
  rows: readonly (typeof notifications.$inferSelect)[],
  emitEvent: boolean,
): Promise<void> {
  if (rows.length === 0) return;
  const lookups = createDeliveryLookups(rows.map((row) => row.actorId));

  const io = emitEvent ? getRuntimeSocketServer() : undefined;
  if (io) {
    const notificationsNamespace = io.of('/notifications');
    await Promise.all(
      rows.map(async (row) => {
        const actor = row.actorId ? await lookups.actor(row.actorId) : null;
        notificationsNamespace.to(`user:${row.recipientId}`).emit('notification', {
          ...serializeNotification(row),
          actorId_populated: toPopulatedActor(actor, row.actorId),
        });
      }),
    );
  }

  try {
    const byType = new Map<(typeof rows)[number]['type'], (typeof rows)[number][]>();
    for (const row of rows) {
      const group = byType.get(row.type);
      if (group) group.push(row);
      else byType.set(row.type, [row]);
    }
    for (const [type, group] of byType) {
      const targets = await loadPushTargets(
        group.map((row) => row.recipientId),
        type,
      );
      if (targets.size === 0) continue;
      await mapWithConcurrency(
        group.filter((row) => targets.has(row.recipientId)),
        NOTIFICATION_FANOUT_CONCURRENCY,
        async (row) => {
          const push = await formatPushForNotification(row, lookups);
          await sendPushToTokens(targets.get(row.recipientId) ?? [], push);
        },
      );
    }
  } catch (error) {
    logger.debug('[Notifications] push delivery failed', { error });
  }

  logger.debug('[Notifications] notifications created', { count: rows.length });
}

/**
 * Creates notifications for mentions in content
 *
 * A post that names more than `MAX_MENTION_NOTIFICATIONS_PER_POST` distinct users
 * is a broadcast, not a conversation, and notifies NOBODY — see
 * {@link isMentionBroadcast} for why nobody rather than the first N. This is the
 * fan-out backstop for EVERY caller: the native compose/reply/thread paths hand
 * this function the post's full persisted `mentions` allowlist, so the list it
 * receives IS the post's mention count and the gate below is exact for them. A
 * caller that holds only a SUBSET of a post's mentions (the federated inbox, which
 * narrows to local users before it gets here) cannot state the post's count from
 * this list and must apply the same predicate itself against the full count — this
 * gate would otherwise let a 30-mention broadcast through on the strength of its
 * one local recipient.
 *
 * @param mentionUserIds - Array of Oxy user IDs who were mentioned
 * @param postId - ID of the post containing the mentions
 * @param actorId - ID of the user who created the post
 * @param entityType - Type of entity ('post' or 'reply')
 * @param repliedToIds - The replied-to post's notification recipients (owner and
 *   accepted collaborators), who hear about this post as a REPLY. A reply that
 *   names the person it answers is one event for them, not two, so they get no
 *   mention on top. They still count toward the broadcast cap — the cap is about
 *   how many people the post names.
 */
export const createMentionNotifications = async (
  mentionUserIds: string[],
  postId: string,
  actorId: string,
  entityType: 'post' | 'reply' = 'post',
  repliedToIds: readonly string[] = [],
): Promise<void> => {
  try {
    if (!mentionUserIds || mentionUserIds.length === 0) return;

    // Get unique user IDs
    const uniqueUserIds = [...new Set(mentionUserIds)];

    if (isMentionBroadcast(uniqueUserIds.length)) {
      logger.warn('[Notifications] suppressed mention fan-out for a broadcast post', {
        mentioned: uniqueUserIds.length,
        cap: MAX_MENTION_NOTIFICATIONS_PER_POST,
      });
      return;
    }

    const repliedTo = new Set(repliedToIds);
    await writeNotifications(
      uniqueUserIds
        .filter((recipientId) => !repliedTo.has(recipientId))
        .map((recipientId) => ({
          recipientId,
          actorId,
          type: 'mention' as const,
          entityId: postId,
          entityType,
        })),
    );
  } catch (error) {
    logger.error('[Notifications] Error creating mention notifications:', error);
  }
};

/**
 * Tell each recipient of a private mention (a `direct` post) that it was
 * addressed to them — ONE `private_mention` per recipient, in place of the
 * mention and reply notices a public post would send, since a recipient may be
 * mentioned and replied to by the same post. Never throws.
 */
export const createPrivateMentionNotifications = async (
  recipientIds: readonly string[],
  postId: string,
  actorId: string,
  entityType: 'post' | 'reply' = 'post',
): Promise<void> => {
  try {
    const unique = [...new Set(recipientIds)];
    if (unique.length === 0) return;
    await writeNotifications(
      unique.map((recipientId) => ({
        recipientId,
        actorId,
        type: 'private_mention' as const,
        entityId: postId,
        entityType,
      })),
    );
  } catch (error) {
    logger.error('[Notifications] Error creating private mention notifications:', error);
  }
};

/**
 * Create notifications for many recipients — `PostCreationService`'s subscriber
 * fan-out is the big caller, and it selects every `post_subscriptions` row for
 * the author with no LIMIT, so a popular author's post arrives here with as many
 * entries as they have subscribers.
 *
 * It costs a multi-row INSERT per 500 recipients, one Oxy lookup for the actor,
 * one push-target query, and an FCM send per recipient that has a device — see
 * {@link writeNotifications}. It once cost an INSERT, an Oxy lookup (twice, for
 * the socket and the push) and two SELECTs per recipient.
 */
export const createBatchNotifications = async (
  notifications: CreateNotificationData[],
  emitEvent: boolean = true,
): Promise<void> => {
  try {
    await writeNotifications(notifications, { emitEvent });
  } catch (error) {
    logger.error('[Notifications] Error creating batch notifications:', error);
  }
};

/** Durable-worker variant of the batch writer: persistence failures reject for retry. */
export const createBatchNotificationsStrict = async (
  notifications: CreateNotificationData[],
): Promise<void> => {
  await writeNotifications(notifications, { throwOnPersistenceError: true });
};

/** Notify owner + accepted collaborators (excludes actor). */
export const createPostAuthorNotifications = async (
  authorship: PostAuthorshipEntry[] | undefined,
  data: Omit<CreateNotificationData, 'recipientId'>,
): Promise<void> => {
  const recipients = getNotificationRecipients(normalizeAuthorship(authorship));
  await writeNotifications(recipients.map((recipientId) => ({ ...data, recipientId })));
};

/** Durable-worker variant: persistence failures reject for outbox retry. */
export const createPostAuthorNotificationsStrict = async (
  authorship: PostAuthorshipEntry[] | undefined,
  data: Omit<CreateNotificationData, 'recipientId'>,
): Promise<void> => {
  const recipients = getNotificationRecipients(normalizeAuthorship(authorship));
  await writeNotifications(
    recipients.map((recipientId) => ({ ...data, recipientId })),
    { throwOnPersistenceError: true },
  );
};

/**
 * How long a `chat_request` keeps a second one from the same sender away: a day.
 */
export const CHAT_REQUEST_QUIET_SECONDS = 24 * 60 * 60;

/**
 * Tell `recipientId` that `senderId` sent them an Allo chat message while they had no chat device
 * yet (`POST /allo/chat-requests`). Content-free: the row names the sender, never the message.
 *
 * At most one per sender → recipient while an earlier one is unread or younger than
 * {@link CHAT_REQUEST_QUIET_SECONDS}. The unique index holds one row per pair, so a later request
 * either finds nothing to change (the earlier one still stands: no write, no push) or turns that
 * row back into a new, unread notification and delivers it. Self, a block either way and the
 * rest of `notificationAccessBatch`'s answer are refused as every other notification is; an
 * unanswered check writes without live delivery, as {@link writeNotifications} does.
 *
 * @returns Whether a notification was created or renewed.
 */
export async function createChatRequestNotification(
  senderId: string,
  recipientId: string,
): Promise<boolean> {
  if (senderId === recipientId) return false;
  const item: CreateNotificationData = {
    recipientId,
    actorId: senderId,
    type: 'chat_request',
    entityId: senderId,
    entityType: 'profile',
  };
  const decisions = await notificationDecisions([item]);
  if (decisions && !decisions.has(dedupKey(item))) return false;

  const now = new Date();
  const quietSince = new Date(now.getTime() - CHAT_REQUEST_QUIET_SECONDS * 1000);
  const rows = await getDb()
    .insert(notifications)
    .values(item)
    .onConflictDoUpdate({
      target: NOTIFICATION_CONFLICT_TARGET,
      set: { read: false, createdAt: now, updatedAt: now },
      setWhere: and(eq(notifications.read, true), lt(notifications.createdAt, quietSince)),
    })
    .returning();

  await deliverNotifications(decisions ? rows : [], true);
  return rows.length > 0;
}

/**
 * Tell a creator a FairCoin tip arrived (`tip`; the actor is the tipper, the entity is the tip). Written
 * ONCE per tip: a tip seen settled again (a redelivered webhook, a second read) finds its row and does
 * nothing, where {@link createNotification} would float the row back to the top of the inbox. Block and
 * mute decisions apply as they do to every other notification. Throws when the row cannot be written, so
 * the caller retries rather than losing the notice.
 */
export async function writeTipNotification(item: CreateNotificationData): Promise<void> {
  const decisions = await notificationDecisions([item]);
  if (decisions && !decisions.has(dedupKey(item))) return;
  const rows = await getDb()
    .insert(notifications)
    .values(item)
    .onConflictDoNothing({ target: NOTIFICATION_CONFLICT_TARGET })
    .returning();
  await deliverNotifications(decisions ? rows : [], true);
}

/**
 * Tell `recipientId` about a statement of reasons about their content (`moderation`): that it
 * was restricted, that an appeal was decided or that the restriction was lifted. The row is the
 * statement's one notice: its first write delivers it, and each later step renews it (unread, newest) so
 * the inbox shows the latest news, not three rows about one case. What it says is read from
 * the statement when the inbox is read (`moderationNoticesFor`), never stored on the row.
 *
 * No block check and no mute: it is a legal notice from the platform (actor `system`), and the
 * only push switch it answers to is the master one.
 */
export async function writeModerationNotification(
  recipientId: string,
  oxyStatementId: string,
): Promise<void> {
  const now = new Date();
  const rows = await getDb()
    .insert(notifications)
    .values({
      recipientId,
      actorId: SYSTEM_NOTIFICATION_ACTOR_ID,
      type: 'moderation',
      entityId: oxyStatementId,
      entityType: 'statement',
    })
    .onConflictDoUpdate({
      target: NOTIFICATION_CONFLICT_TARGET,
      set: { read: false, createdAt: now, updatedAt: now },
    })
    .returning();
  await deliverNotifications(rows, true);
}

/**
 * Event changes commit their inbox notice in the SAME transaction as the change.
 * One inbox row per event/actor/kind is refreshed for a new revision. A retry of
 * the event command is a no-op before reaching here, so it cannot mark a read
 * notice unread again. Socket/push delivery after commit remains best effort.
 */
export async function writeEventNotifications(
  tx: import('../db/postgres').Transaction,
  data: { postId: string; actorId: string; recipients: string[]; cancelled: boolean },
): Promise<(typeof notifications.$inferSelect)[]> {
  const result: (typeof notifications.$inferSelect)[] = [];
  for (let i = 0; i < data.recipients.length; i += NOTIFICATION_INSERT_CHUNK) {
    const recipients = data.recipients
      .slice(i, i + NOTIFICATION_INSERT_CHUNK)
      .filter((id) => id !== data.actorId);
    if (!recipients.length) continue;
    const now = new Date();
    result.push(
      ...(await tx
        .insert(notifications)
        .values(
          recipients.map((recipientId) => ({
            recipientId,
            actorId: data.actorId,
            entityId: data.postId,
            entityType: 'post' as const,
            type: data.cancelled ? ('event_cancelled' as const) : ('event_updated' as const),
          })),
        )
        .onConflictDoUpdate({
          target: NOTIFICATION_CONFLICT_TARGET,
          set: { read: false, createdAt: now, updatedAt: now },
        })
        .returning()),
    );
  }
  return result;
}

export async function deliverEventNotifications(
  rows: (typeof notifications.$inferSelect)[],
): Promise<void> {
  await deliverNotifications(rows, true);
}
