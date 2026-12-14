/**
 * ONE-SHOT: move the owner's Mention channel to an Allo standard channel (Allo ADR 0004 §8).
 *
 * The owner chose MOVE, not copy: every post of the channel account becomes a message of
 * an Allo standard channel owned by the same Oxy account (same order, its original date,
 * text and links kept, media re-linked or copied to Oxy), the post is then deleted here,
 * and its old `/p/<id>` answers 404 like any deleted post (the owner's clean cut: no
 * redirect). `channel_moves` is the move's own record: what apply already published (its
 * idempotency), what delete may delete, and the map the reports and a rollback read.
 *
 * Three passes, each its own run, each writing a JSON report (`--report`, else
 * `channel-move-<mode>-<time>.json` in the working directory):
 *
 *  1. `--mode=plan` (the default): reads the channel's posts (oldest first; replies,
 *     boosts, reposts and unpublished posts are not the channel's timeline and are left
 *     out) and says what each becomes and what is skipped and why. Writes nothing,
 *     calls nothing but Mention's database and Oxy's profile read. Besides the report
 *     file it logs one `[moveChannelToAllo] post` line per post (its id, status, reason
 *     and shape, never its text) and a `[moveChannelToAllo] complete` line with the
 *     counts: what `run-channel-move.yml` collects from CloudWatch.
 *
 *     Never cut: a post Allo cannot hold whole is skipped and reported (a type or an
 *     attachment Allo has no form for, over Allo's limits, not public, or marked
 *     sensitive, since an Allo standard channel is public and has no content warning).
 *  2. `--mode=apply --confirm=moveChannelToAllo`: only when Allo's channels are live in
 *     production and the owner says go. Finds or creates the Allo channel
 *     (`POST /v1/channels`), then for each post not yet moved: copies media that is not on
 *     Oxy Cloud into the channel's Oxy files, publishes it (`POST /v1/channels/:id/posts`
 *     with `sourceRef = mention:<postId>` and `publishedAt` = its original date) and writes
 *     its `channel_moves` row. IDEMPOTENT: a post with a row is skipped, and a post
 *     published whose row was never written (a crash between the two) is answered by Allo
 *     from its `sourceRef` (200, the same message), so a rerun never duplicates.
 *  3. `--mode=delete --confirm=moveChannelToAllo`: a separate go, after the owner has
 *     checked the Allo channel. Deletes ONLY posts that have a `channel_moves` row, through
 *     `deleteAuthoredPost` (the path `DELETE /posts/:id` takes: the cascade, caches, the
 *     edge purge, the federated Delete).
 *
 * The Allo API is named on the command line (`--allo-api-url`), never defaulted, so no
 * run reaches production by accident. Mention calls it as itself, acting for the channel
 * account with the person who operates it as the requester (`--operator-oxy-user-id`):
 * Oxy ADR 0066's `actingFor`, declared in Oxy's first-party registry (Mention → Allo,
 * write). Oxy checks live that the person holds `account:act_as` over the channel and
 * records the use for them; Allo admits the call only on the move's three routes. No
 * session, token or secret of the person's is used.
 *
 * ROLLBACK
 *  - Before `delete`: nothing is lost. Delete the Allo channel's messages (each carries
 *    `sourceRef = mention:<postId>`; or the whole channel with `DELETE /v1/channels/:id`)
 *    and `DELETE FROM channel_moves WHERE allo_channel_handle = '<handle>'`.
 *  - After `delete`: the posts can be published again in Mention from the Allo copies and
 *    the apply report (text, media URLs, original dates), but their likes, replies,
 *    reposts and federation history are gone for good. That is why `delete` waits for its
 *    own explicit go. `docs/channel-move-to-allo.md` has the runbook.
 */

import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { writeFile } from 'node:fs/promises';
import { stripHandlePrefix } from '@mention/shared-types/handle';
import { config } from '../config';
import { connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { postContentVariants, postMedia } from '../db/schema/postContent';
import {
  findChannelMoves,
  recordChannelMove,
  type ChannelMove,
} from '../db/channels/channelMoveRepository';
import { resolveAvatarUrl, resolveMediaRef } from '../utils/mediaResolver';
import type { ServiceHttpClient } from '@oxy.so/core/server';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { resolveUserSummaries } from '../services/posts/PostHydrationService';
import { deleteAuthoredPost } from '../services/posts/PostDeletionService';
import { closeAdminScriptResources, registerAdminScriptServices } from './lib/adminScriptLifecycle';
import { oxyCdnUrlClient } from '../utils/oxyCdnUrlClient';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'moveChannelToAllo';

/** Exit code for "some posts failed; run again" (as `importTelegramChannelExport`). */
export const EXIT_INCOMPLETE = 75;

/** Allo's limits for a standard channel post (ADR 0004 §2). */
export const ALLO_POST_MAX_TEXT = 4096;
export const ALLO_POST_MAX_MEDIA = 10;
/** A copied media file larger than this is not fetched (Oxy's own upload limit is the real bound). */
const MAX_COPY_BYTES = 100 * 1024 * 1024;

/** The Mention post types that are a channel post Allo can hold. */
const MOVABLE_TYPES = new Set(['text', 'image', 'video', 'quote']);

export type MoveMode = 'plan' | 'apply' | 'delete';

/** One media item of a Mention post, as `post_media` holds it. */
export interface SourceMedia {
  mediaId: string;
  type: 'image' | 'video' | 'gif';
  mime: string | null;
  width: number | null;
  height: number | null;
  alt: string | null;
  sizeBytes: number | null;
  remoteUrl: string | null;
  cachedFromFederation: boolean | null;
  withheld: string | null;
}

/** One post of the channel, oldest first. */
export interface SourcePost {
  id: string;
  type: string;
  createdAt: Date;
  text: string;
  linkUrl: string | null;
  quoteOf: string | null;
  media: SourceMedia[];
  /** `posts.visibility`: only `public` can become a post of a public Allo channel. */
  visibility: string;
  /** `posts.metadata_is_sensitive`: Allo has no content warning to carry it. */
  sensitive: boolean;
  /** What the post carries that an Allo channel post (text and media) has no form for. */
  attachments: PostAttachment[];
  /** A place was attached: dropped (Allo has no location), said so in the plan. */
  hasLocation: boolean;
}

/** The parts of a Mention post beyond text and media. */
export type PostAttachment = 'poll' | 'article' | 'event' | 'room' | 'podcast' | 'case';

/** A media item as Allo's `POST /v1/channels/:id/posts` takes it. */
export interface AlloMedia {
  kind: 'image' | 'video' | 'file';
  url: string;
  mime: string;
  width?: number;
  height?: number;
  alt?: string;
  bytes?: number;
}

/** What becomes of one media item: kept by its Oxy Cloud URL, or copied there first. */
export type MediaPlan =
  | { action: 'relink'; media: AlloMedia }
  | { action: 'copy'; from: string; media: Omit<AlloMedia, 'url'> };

export type PostPlan =
  | { postId: string; status: 'moved'; alloPostId: string }
  | {
      postId: string;
      status: 'pending';
      publishedAt: string;
      text: string;
      media: MediaPlan[];
      droppedMedia: number;
      droppedLocation: boolean;
    }
  | { postId: string; status: 'skipped'; reason: string };

export interface ChannelTarget {
  channelOxyUserId: string;
  alloHandle: string;
  name: string;
  avatarUrl?: string;
  /** Whose Oxy files a copied media file goes to on whose behalf (Mention's `oxy:files`, ADR 0066). */
  operatorOxyUserId?: string;
}

export interface AlloChannelsClient {
  /** The channel with this handle, created for the account when it does not exist yet. */
  findOrCreateChannel(target: ChannelTarget): Promise<{ id: string; handle: string }>;
  publish(
    channelId: string,
    body: { text: string; media: AlloMedia[]; sourceRef: string; publishedAt: string },
  ): Promise<{ id: string }>;
}

export interface MoveDeps {
  listChannelPosts(channelOxyUserId: string): Promise<SourcePost[]>;
  findMoves(postIds: readonly string[]): Promise<Map<string, ChannelMove>>;
  recordMove(move: Omit<ChannelMove, 'movedAt'>): Promise<void>;
  /** The public Oxy Cloud URL of an Oxy file id. */
  oxyFileUrl(mediaId: string): string;
  /** Copies a file at `from` into the channel's Oxy files; answers its Oxy Cloud URL. */
  copyMedia(params: {
    from: string;
    mime: string;
    ownerOxyUserId: string;
    operatorOxyUserId?: string;
  }): Promise<string>;
  /** `deleteAuthoredPost`: true when the post was deleted. */
  deletePost(postId: string, authorOxyUserId: string): Promise<boolean>;
  allo?: AlloChannelsClient;
}

export interface MoveReport {
  mode: MoveMode;
  channelOxyUserId: string;
  alloHandle: string;
  alloChannelId?: string;
  startedAt: string;
  finishedAt?: string;
  postsRead: number;
  alreadyMoved: number;
  pending: number;
  moved: number;
  skipped: number;
  failed: number;
  deleted: number;
  mediaRelinked: number;
  mediaCopied: number;
  posts: Array<
    | PostPlan
    | { postId: string; status: 'failed'; reason: string }
    | { postId: string; status: 'deleted' }
  >;
}

/** Allo's `sourceRef` of a moved post: the key that makes a rerun answer the same message. */
export function sourceRefOf(postId: string): string {
  return `mention:${postId}`;
}

/** An Allo handle from a Mention username: lowercase, `[a-z0-9_]`, 3–32 (ADR 0004 §2). */
export function alloHandleFrom(username: string): string {
  const handle = stripHandlePrefix(username)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .slice(0, 32);
  if (!/^[a-z0-9_]{3,32}$/.test(handle)) {
    throw new Error(`@${username} gives no valid Allo handle; pass --allo-handle`);
  }
  return handle;
}

function isOnOxyCloud(url: string): boolean {
  try {
    return new URL(url).host.toLowerCase() === new URL(oxyCdnUrlClient.cloudURL).host.toLowerCase();
  } catch {
    return false;
  }
}

function mimeOf(media: SourceMedia): string {
  if (media.mime) return media.mime;
  if (media.type === 'gif') return 'image/gif';
  return media.type === 'video' ? 'video/mp4' : 'image/jpeg';
}

function mediaPlanOf(media: SourceMedia, deps: Pick<MoveDeps, 'oxyFileUrl'>): MediaPlan | null {
  const base: Omit<AlloMedia, 'url'> = {
    kind: media.type === 'video' ? 'video' : 'image',
    mime: mimeOf(media),
    ...(media.width ? { width: media.width } : {}),
    ...(media.height ? { height: media.height } : {}),
    ...(media.alt ? { alt: media.alt } : {}),
    ...(media.sizeBytes ? { bytes: media.sizeBytes } : {}),
  };
  // A Mention-native file is an Oxy file already: it moves by its Cloud URL.
  if (!media.cachedFromFederation && media.mediaId) {
    return { action: 'relink', media: { ...base, url: deps.oxyFileUrl(media.mediaId) } };
  }
  const from = media.remoteUrl ?? '';
  if (isOnOxyCloud(from)) return { action: 'relink', media: { ...base, url: from } };
  if (/^https?:\/\//i.test(from)) return { action: 'copy', from, media: base };
  return null;
}

/** The text an Allo message carries: the post's own, plus a link it showed as a card or quoted. */
function textOf(post: SourcePost): string {
  const parts = [post.text.trim()];
  if (post.linkUrl && !post.text.includes(post.linkUrl)) parts.push(post.linkUrl);
  if (post.quoteOf) parts.push(`${config.web.origin}/p/${encodeURIComponent(post.quoteOf)}`);
  return parts.filter((part) => part.length > 0).join('\n\n');
}

/** What each post becomes. Pure: reads nothing, writes nothing. */
export function planPosts(
  source: readonly SourcePost[],
  moves: ReadonlyMap<string, ChannelMove>,
  deps: Pick<MoveDeps, 'oxyFileUrl'>,
): PostPlan[] {
  return source.map((post): PostPlan => {
    const move = moves.get(post.id);
    if (move) return { postId: post.id, status: 'moved', alloPostId: move.alloPostId };
    if (!MOVABLE_TYPES.has(post.type)) {
      return { postId: post.id, status: 'skipped', reason: `type ${post.type} has no Allo form` };
    }
    if (post.visibility !== 'public') {
      return {
        postId: post.id,
        status: 'skipped',
        reason: `visibility ${post.visibility}: an Allo standard channel is public`,
      };
    }
    if (post.attachments.length > 0) {
      return {
        postId: post.id,
        status: 'skipped',
        reason: `carries ${post.attachments.join(', ')}, which an Allo channel post has no form for`,
      };
    }
    if (post.sensitive) {
      return {
        postId: post.id,
        status: 'skipped',
        reason: 'marked sensitive: an Allo channel post has no content warning',
      };
    }
    const text = textOf(post);
    if (text.length > ALLO_POST_MAX_TEXT) {
      return {
        postId: post.id,
        status: 'skipped',
        reason: `text is ${text.length} characters, over ${ALLO_POST_MAX_TEXT}`,
      };
    }
    const shown = post.media.filter((media) => !media.withheld);
    const media = shown
      .map((item) => mediaPlanOf(item, deps))
      .filter((item): item is MediaPlan => item !== null);
    if (media.length > ALLO_POST_MAX_MEDIA) {
      return {
        postId: post.id,
        status: 'skipped',
        reason: `${media.length} media, over ${ALLO_POST_MAX_MEDIA}`,
      };
    }
    const droppedMedia = post.media.length - media.length;
    if (text.length === 0 && media.length === 0) {
      return {
        postId: post.id,
        status: 'skipped',
        reason: 'nothing left to move (no text, no movable media)',
      };
    }
    return {
      postId: post.id,
      status: 'pending',
      publishedAt: post.createdAt.toISOString(),
      text,
      media,
      droppedMedia,
      droppedLocation: post.hasLocation,
    };
  });
}

/**
 * One plan line for the logs: the post's place in the timeline, its date, shape and
 * fate, never its text. The logger redacts ids, so a post is its `position` (oldest
 * first, 1-based) and its date; the report file keeps the ids.
 */
export function planLineOf(
  plan: PostPlan,
  source: SourcePost | undefined,
  position: number,
): Record<string, unknown> {
  const base = {
    position,
    postedAt: source?.createdAt.toISOString() ?? null,
    status: plan.status,
    type: source?.type ?? null,
  };
  if (plan.status === 'skipped') return { ...base, reason: plan.reason };
  if (plan.status === 'moved') return { ...base, alloPostId: plan.alloPostId };
  return {
    ...base,
    textChars: plan.text.length,
    links: (plan.text.match(/https?:\/\/\S+/g) ?? []).length,
    quote: Boolean(source?.quoteOf),
    media: plan.media.map((item) => `${item.media.kind}:${item.action}`),
    droppedMedia: plan.droppedMedia,
    droppedLocation: plan.droppedLocation,
  };
}

function emptyReport(mode: MoveMode, target: ChannelTarget): MoveReport {
  return {
    mode,
    channelOxyUserId: target.channelOxyUserId,
    alloHandle: target.alloHandle,
    startedAt: new Date().toISOString(),
    postsRead: 0,
    alreadyMoved: 0,
    pending: 0,
    moved: 0,
    skipped: 0,
    failed: 0,
    deleted: 0,
    mediaRelinked: 0,
    mediaCopied: 0,
    posts: [],
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one pass. `plan` and `apply` read the same plan; `delete` reads only the mapping. */
export async function moveChannelToAllo(
  mode: MoveMode,
  target: ChannelTarget,
  deps: MoveDeps,
): Promise<MoveReport> {
  const report = emptyReport(mode, target);
  const source = await deps.listChannelPosts(target.channelOxyUserId);
  const moves = await deps.findMoves(source.map((post) => post.id));
  report.postsRead = source.length;

  if (mode === 'delete') {
    for (const post of source) {
      if (!moves.has(post.id)) continue;
      try {
        if (await deps.deletePost(post.id, target.channelOxyUserId)) {
          report.deleted++;
          report.posts.push({ postId: post.id, status: 'deleted' });
        } else {
          report.failed++;
          report.posts.push({
            postId: post.id,
            status: 'failed',
            reason: 'not deleted (already gone or not the channel’s)',
          });
        }
      } catch (error) {
        report.failed++;
        report.posts.push({ postId: post.id, status: 'failed', reason: errorText(error) });
      }
    }
    report.finishedAt = new Date().toISOString();
    return report;
  }

  const plans = planPosts(source, moves, deps);
  for (const plan of plans) {
    if (plan.status === 'moved') report.alreadyMoved++;
    else if (plan.status === 'skipped') report.skipped++;
    else report.pending++;
  }

  if (mode === 'plan') {
    report.posts = plans;
    for (const plan of plans) {
      if (plan.status !== 'pending') continue;
      for (const media of plan.media) {
        if (media.action === 'relink') report.mediaRelinked++;
        else report.mediaCopied++;
      }
    }
    report.finishedAt = new Date().toISOString();
    return report;
  }

  if (!deps.allo) throw new Error('apply needs the Allo client');
  const channel = await deps.allo.findOrCreateChannel(target);
  report.alloChannelId = channel.id;
  for (const plan of plans) {
    if (plan.status !== 'pending') {
      report.posts.push(plan);
      continue;
    }
    try {
      const media: AlloMedia[] = [];
      for (const item of plan.media) {
        if (item.action === 'relink') {
          media.push(item.media);
          report.mediaRelinked++;
        } else {
          const url = await deps.copyMedia({
            from: item.from,
            mime: item.media.mime,
            ownerOxyUserId: target.channelOxyUserId,
            ...(target.operatorOxyUserId ? { operatorOxyUserId: target.operatorOxyUserId } : {}),
          });
          media.push({ ...item.media, url });
          report.mediaCopied++;
        }
      }
      const published = await deps.allo.publish(channel.id, {
        text: plan.text,
        media,
        sourceRef: sourceRefOf(plan.postId),
        publishedAt: plan.publishedAt,
      });
      // The row comes after Allo answered and before any delete: it is what the delete
      // pass reads, so it never names a message that does not exist.
      await deps.recordMove({
        mentionPostId: plan.postId,
        alloChannelHandle: channel.handle,
        alloPostId: published.id,
      });
      report.moved++;
      report.posts.push({ postId: plan.postId, status: 'moved', alloPostId: published.id });
    } catch (error) {
      report.failed++;
      report.posts.push({ postId: plan.postId, status: 'failed', reason: errorText(error) });
      logger.warn('[moveChannelToAllo] post failed', {
        postId: plan.postId,
        reason: errorText(error),
      });
    }
  }
  report.finishedAt = new Date().toISOString();
  return report;
}

/** Allo's application id in Oxy's first-party registry: its service tokens' audience is `oxy-service:<id>`. */
export const ALLO_APPLICATION_ID = '6a2f851751b784a86fd0e92b';

/**
 * Allo's channel API over an authenticated `fetch`: Mention's service client acting for the
 * channel account and its operator (`createServiceClient({ actingFor })`), which sets the
 * service token and the acting headers on every request.
 */
export function createAlloChannelsClient(options: {
  baseUrl: string;
  fetchImpl: typeof fetch;
}): AlloChannelsClient {
  const fetchImpl = options.fetchImpl;
  const base = options.baseUrl.replace(/\/+$/, '');

  async function call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown }> {
    const response = await fetchImpl(`${base}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json };
  }

  /** The record in an answer that is either the record itself or `{ <key>: record }`. */
  function recordOf(json: unknown, key: string): { id: string; handle?: string } {
    const outer = (json ?? {}) as Record<string, unknown>;
    const inner = (outer[key] ?? outer) as Record<string, unknown>;
    if (typeof inner.id !== 'string') throw new Error(`Allo answered no ${key} id`);
    return { id: inner.id, ...(typeof inner.handle === 'string' ? { handle: inner.handle } : {}) };
  }

  function failure(what: string, status: number, json: unknown): Error {
    const code = ((json ?? {}) as { error?: { code?: string } }).error?.code ?? 'unknown';
    return new Error(`${what}: Allo answered ${status} (${code})`);
  }

  return {
    async findOrCreateChannel(target) {
      const found = await call('GET', `/v1/channels/${encodeURIComponent(target.alloHandle)}`);
      if (found.status === 200) {
        const channel = recordOf(found.json, 'channel');
        const outer = (found.json ?? {}) as Record<string, unknown>;
        const record = (outer.channel ?? outer) as { ownerAccountId?: unknown; kind?: unknown };
        if (
          record.ownerAccountId !== undefined &&
          record.ownerAccountId !== target.channelOxyUserId
        ) {
          throw new Error(`@${target.alloHandle} on Allo belongs to another account`);
        }
        if (record.kind !== undefined && record.kind !== 'standard') {
          throw new Error(`@${target.alloHandle} on Allo is not a standard channel`);
        }
        return { id: channel.id, handle: channel.handle ?? target.alloHandle };
      }
      if (found.status !== 404) throw failure('finding the channel', found.status, found.json);
      const created = await call('POST', '/v1/channels', {
        ownerAccountId: target.channelOxyUserId,
        handle: target.alloHandle,
        name: target.name,
        kind: 'standard',
        ...(target.avatarUrl ? { avatarUrl: target.avatarUrl } : {}),
      });
      if (created.status !== 201 && created.status !== 200) {
        throw failure('creating the channel', created.status, created.json);
      }
      const channel = recordOf(created.json, 'channel');
      return { id: channel.id, handle: channel.handle ?? target.alloHandle };
    },

    async publish(channelId, body) {
      const answer = await call(
        'POST',
        `/v1/channels/${encodeURIComponent(channelId)}/posts`,
        body,
      );
      // 201 a new message; 200 the one this `sourceRef` already made (a rerun).
      if (answer.status !== 201 && answer.status !== 200) {
        throw failure(`publishing ${body.sourceRef}`, answer.status, answer.json);
      }
      return { id: recordOf(answer.json, 'post').id };
    },
  };
}

/** The channel's own timeline, oldest first, with each post's primary text and its media. */
export async function listChannelPosts(channelOxyUserId: string): Promise<SourcePost[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: posts.id,
      type: posts.type,
      createdAt: posts.createdAt,
      linkUrl: posts.contentLinkUrl,
      quoteOf: posts.quoteOf,
      visibility: posts.visibility,
      sensitive: posts.metadataIsSensitive,
      pollId: posts.contentPollId,
      articleId: posts.contentArticleId,
      eventId: posts.contentEventId,
      vibbrEventId: posts.contentVibbrEventId,
      roomId: posts.contentRoomId,
      podcastId: posts.contentPodcastSyraId,
      caseId: posts.contentHomiioCaseId,
      contentPlace: posts.contentLocationAddress,
      contentLatitude: posts.contentLocationLatitude,
      latitude: posts.locationLatitude,
    })
    .from(posts)
    .where(
      and(
        eq(posts.oxyUserId, channelOxyUserId),
        eq(posts.isReply, false),
        isNull(posts.parentPostId),
        isNull(posts.repostOf),
        eq(posts.status, 'published'),
      ),
    )
    .orderBy(asc(posts.createdAt), asc(posts.id));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const texts = new Map<string, string>();
  const media = new Map<string, SourceMedia[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const variants = await db
      .select({ postId: postContentVariants.postId, body: postContentVariants.body })
      .from(postContentVariants)
      .where(and(inArray(postContentVariants.postId, chunk), eq(postContentVariants.position, 0)));
    for (const variant of variants) texts.set(variant.postId, variant.body);
    const items = await db
      .select()
      .from(postMedia)
      .where(inArray(postMedia.postId, chunk))
      .orderBy(asc(postMedia.postId), asc(postMedia.position));
    for (const item of items) {
      const list = media.get(item.postId) ?? [];
      list.push({
        mediaId: item.mediaId,
        type: item.type,
        mime: item.mime,
        width: item.width,
        height: item.height,
        alt: item.alt,
        sizeBytes: item.sizeBytes ?? item.legacySizeBytes,
        remoteUrl: item.remoteUrl,
        cachedFromFederation: item.cachedFromFederation,
        withheld: item.withheld,
      });
      media.set(item.postId, list);
    }
  }
  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    createdAt: row.createdAt,
    text: texts.get(row.id) ?? '',
    linkUrl: row.linkUrl,
    quoteOf: row.quoteOf,
    media: media.get(row.id) ?? [],
    visibility: row.visibility,
    sensitive: row.sensitive,
    attachments: attachmentsOf(row),
    hasLocation: row.contentPlace !== null || row.contentLatitude !== null || row.latitude !== null,
  }));
}

function attachmentsOf(row: {
  pollId: string | null;
  articleId: string | null;
  eventId: string | null;
  vibbrEventId: string | null;
  roomId: string | null;
  podcastId: string | null;
  caseId: string | null;
}): PostAttachment[] {
  const found: PostAttachment[] = [];
  if (row.pollId) found.push('poll');
  if (row.articleId) found.push('article');
  if (row.eventId || row.vibbrEventId) found.push('event');
  if (row.roomId) found.push('room');
  if (row.podcastId) found.push('podcast');
  if (row.caseId) found.push('case');
  return found;
}

async function copyMedia(params: {
  from: string;
  mime: string;
  ownerOxyUserId: string;
  operatorOxyUserId?: string;
}): Promise<string> {
  const response = await fetch(params.from, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`media answered ${response.status}`);
  const length = Number(response.headers.get('content-length') ?? '0');
  if (length > MAX_COPY_BYTES) throw new Error(`media is ${length} bytes, over ${MAX_COPY_BYTES}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_COPY_BYTES) throw new Error(`media is over ${MAX_COPY_BYTES} bytes`);
  // Mention's declared `oxy:files`, for the channel the operator runs (ADR 0066), as the
  // Telegram import uploads: the file is the CHANNEL's, public.
  const file = await getServiceOxyClient()
    .assets.actingFor({
      accountId: params.ownerOxyUserId,
      ...(params.operatorOxyUserId ? { requesterAccountId: params.operatorOxyUserId } : {}),
    })
    .uploadUserMedia(params.ownerOxyUserId, bytes, params.mime, {
      originalName: new URL(params.from).pathname.split('/').pop() || 'media',
      visibility: 'public',
    });
  return resolveMediaRef(file.id).url;
}

async function main(): Promise<number> {
  const args = parseScriptArgs([
    'mode',
    'confirm',
    'channel-oxy-user-id',
    'channel-username',
    'allo-handle',
    'allo-api-url',
    'operator-oxy-user-id',
    'report',
  ]);
  const mode = (args.mode ?? 'plan') as MoveMode;
  if (!['plan', 'apply', 'delete'].includes(mode))
    throw new Error('--mode is plan, apply or delete');
  const channelOxyUserId = (args['channel-oxy-user-id'] ?? '').trim();
  const channelUsername = stripHandlePrefix(args['channel-username'] ?? '');
  if (!channelOxyUserId || !channelUsername) {
    throw new Error('--channel-oxy-user-id and --channel-username are required');
  }
  const alloHandle = args['allo-handle']?.trim() || alloHandleFrom(channelUsername);
  if (!/^[a-z0-9_]{3,32}$/.test(alloHandle))
    throw new Error('--allo-handle must match ^[a-z0-9_]{3,32}$');
  const operatorOxyUserId = (args['operator-oxy-user-id'] ?? '').trim() || undefined;
  const reportPath = args.report?.trim() || `channel-move-${mode}-${Date.now()}.json`;

  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: mode === 'plan' });

  let allo: AlloChannelsClient | undefined;
  let alloTransport: ServiceHttpClient | undefined;
  if (mode === 'apply') {
    const baseUrl = (args['allo-api-url'] ?? '').trim();
    if (!/^https?:\/\//.test(baseUrl))
      throw new Error('--allo-api-url is required with --mode=apply');
    if (!operatorOxyUserId)
      throw new Error(
        '--operator-oxy-user-id (the person who operates the channel) is required with --mode=apply',
      );
    alloTransport = getServiceOxyClient().createServiceClient({
      baseURL: baseUrl,
      audience: `oxy-service:${ALLO_APPLICATION_ID}`,
      actingFor: { accountId: channelOxyUserId, requesterAccountId: operatorOxyUserId },
    });
    allo = createAlloChannelsClient({ baseUrl, fetchImpl: alloTransport.fetch });
  }

  await connectPostgres();
  await registerAdminScriptServices();
  let planSources: SourcePost[] = [];
  try {
    const summary = (await resolveUserSummaries([channelOxyUserId])).get(channelOxyUserId);
    if (summary?.user?.username !== channelUsername) {
      throw new Error(
        `account ${channelOxyUserId} is @${summary?.user?.username ?? '?'}, not @${channelUsername}`,
      );
    }
    const user = summary.user as { name?: { displayName?: string }; avatar?: string };
    const avatar = resolveAvatarUrl(user.avatar);
    const report = await moveChannelToAllo(
      mode,
      {
        channelOxyUserId,
        alloHandle,
        name: (user.name?.displayName || channelUsername).slice(0, 80),
        ...(avatar && isOnOxyCloud(avatar) ? { avatarUrl: avatar } : {}),
        ...(operatorOxyUserId ? { operatorOxyUserId } : {}),
      },
      {
        listChannelPosts: async (id) => {
          planSources = await listChannelPosts(id);
          return planSources;
        },
        findMoves: (ids) => findChannelMoves(ids),
        recordMove: (move) => recordChannelMove(move),
        oxyFileUrl: (mediaId) => resolveMediaRef(mediaId).url,
        copyMedia,
        deletePost: async (postId, authorId) =>
          (await deleteAuthoredPost(postId, authorId)) !== null,
        ...(allo ? { allo } : {}),
      },
    );
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    const { posts: _posts, ...summaryLine } = report;
    if (mode === 'plan') {
      const sources = new Map(planSources.map((post) => [post.id, post]));
      report.posts.forEach((plan, index) => {
        if (plan.status === 'failed' || plan.status === 'deleted') return;
        logger.info(
          '[moveChannelToAllo] post',
          planLineOf(plan, sources.get(plan.postId), index + 1),
        );
      });
    }
    logger.info('[moveChannelToAllo] complete', { ...summaryLine, report: reportPath });
    return report.failed > 0 ? EXIT_INCOMPLETE : 0;
  } finally {
    alloTransport?.dispose();
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      logger.error('[moveChannelToAllo] failed', { reason: errorText(error) });
      process.exit(1);
    });
}
