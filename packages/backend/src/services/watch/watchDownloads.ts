import { createHash, randomBytes } from 'node:crypto';
import { OxyApiError } from '@oxy.so/core';
import type { ActingFor } from '@oxy.so/core/server';
import { config } from '../../config';
import { ApiError } from '../../utils/error';
import { oxyCdnUrlClient } from '../../utils/oxyCdnUrlClient';
import { callerOxyUser } from '../../utils/oxyHelpers';
import { getRedisClient } from '../../utils/redis';
import { personActingFor, type RequestSafetyContext } from '../../utils/safetyRequester';
import { hasMentionPlus } from '../accounts/mentionPlusAccess';
import { readMentionPlusForRequest } from '../accounts/mentionPlusFeatures';
import { canRequestReadPost } from '../posts/access/postReadAccess';
import { loadReadablePosts } from '../posts/postBatchReads';
import { isDownloadableVideo } from './downloadableVideo';
import { MAX_WATCH_MEDIA_INDEX } from './watchHistory';

const LIFETIME_SECONDS = 60;
export const DOWNLOAD_FILE_PATH = '/watch/downloads/file';
const VIDEO_EXTENSIONS = new Map([
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['video/quicktime', 'mov'],
  ['video/x-m4v', 'm4v'],
  ['video/x-matroska', 'mkv'],
  ['video/ogg', 'ogv'],
]);

interface VideoDownload {
  subject: ActingFor;
  postId: string;
  fileId: string;
  ownerId: string;
  mime: string;
  size: number;
}

function unavailable() {
  return new ApiError(404, 'Video not found', 'VIDEO_NOT_FOUND');
}

function ticketKey(token: string) {
  return `watch:download:${createHash('sha256').update(token).digest('hex')}`;
}

/** Use the same zero-based index the player sees after inaccessible media have been removed. */
async function authorize(
  req: RequestSafetyContext,
  postId: string,
  index: string,
): Promise<VideoDownload> {
  if (!req.user) throw new ApiError(401, 'Unauthorized', 'UNAUTHORIZED');
  const user = callerOxyUser(req);
  if (!user) throw new ApiError(403, 'A foreground session is required', 'SESSION_REQUIRED');
  // Downloads always require a live grant, even when the rollout switch for other Plus features is off.
  if (!(await readMentionPlusForRequest(req))) {
    throw new ApiError(403, 'Video downloads require Mention Plus', 'MENTION_PLUS_REQUIRED');
  }
  if (
    !postId ||
    postId.length > 128 ||
    !/^(0|[1-9]\d?)$/.test(index) ||
    Number(index) > MAX_WATCH_MEDIA_INDEX
  ) {
    throw unavailable();
  }
  const [post] = await loadReadablePosts(req, [postId]);
  if (!post || post.id !== postId || post.film || post.metadata.visibility !== 'public')
    throw unavailable();
  const media = (post.content.media ?? post.attachments.media ?? [])[Number(index)];
  if (
    media?.type !== 'video' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(media.id) ||
    media.id.startsWith('temp-')
  ) {
    throw unavailable();
  }
  const fileId = media.id;
  const ownerId = post.user.id;
  if (!(await isDownloadableVideo(postId, fileId, ownerId))) throw unavailable();
  // A post can name somebody else's file or mislabel an image. Ask Files as the viewer for
  // the actual owner, visibility and media type. No bearer URL is minted by this lookup.
  // The detail read can be cached. Re-check current safety and access for both the probe
  // and the ticket while Files checks the selected asset.
  const [readable, { file }] = await Promise.all([
    canRequestReadPost(req, postId),
    user.assets.get(fileId).catch((error: unknown) => {
      if (error instanceof OxyApiError && [403, 404, 410, 451].includes(error.status))
        throw unavailable();
      throw error;
    }),
  ]);
  if (
    !readable ||
    file.id !== fileId ||
    file.ownerUserId !== ownerId ||
    file.ownerApplicationId ||
    file.status !== 'active' ||
    file.visibility !== 'public' ||
    !VIDEO_EXTENSIONS.has(file.mime) ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0
  )
    throw unavailable();
  return {
    postId,
    fileId,
    ownerId,
    mime: file.mime,
    size: file.size,
    subject: personActingFor(req, req.user.id),
  };
}

/** Probing a video must not create a ticket or expose anything about a refused post. */
export async function canDownloadVideo(req: RequestSafetyContext, postId: string, index: string) {
  try {
    await authorize(req, postId, index);
    return true;
  } catch (error) {
    if (error instanceof ApiError && [403, 404].includes(error.statusCode)) return false;
    throw error;
  }
}

export async function issueVideoDownload(req: RequestSafetyContext, postId: string, index: string) {
  const video = await authorize(req, postId, index);
  const token = randomBytes(32).toString('hex');
  const created = await getRedisClient().set(ticketKey(token), JSON.stringify(video), {
    EX: LIFETIME_SECONDS,
    NX: true,
  });
  if (!created) throw new ApiError(503, 'Download unavailable', 'DOWNLOAD_UNAVAILABLE');
  return {
    url: `${config.publicApiUrl}${DOWNLOAD_FILE_PATH}/${token}`,
    expiresIn: LIFETIME_SECONDS,
  };
}

/** No session, file address, HLS path or download secret is stored in the ticket record. */
export async function redeemVideoDownload(token: string, signal: AbortSignal) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw unavailable();
  const value = await getRedisClient().getDel(ticketKey(token));
  if (!value) throw unavailable();
  const { subject, postId, fileId, ownerId, mime, size } = JSON.parse(value) as VideoDownload;
  const extension = VIDEO_EXTENSIONS.get(mime);
  if (!extension || !/^[A-Za-z0-9_-]{1,128}$/.test(fileId)) throw unavailable();
  if (!(await hasMentionPlus(subject)) || !(await isDownloadableVideo(postId, fileId, ownerId))) {
    throw unavailable();
  }

  // Only the SDK's public original. The CDN may resolve the bare id to a content-addressed
  // path on the same origin. Never follow another host or send cookies or account credentials.
  const original = new URL(oxyCdnUrlClient.assets.publicUrl(fileId));
  if (original.protocol !== 'https:') throw unavailable();
  const options = { signal, redirect: 'manual' as const };
  let result = await fetch(original, options);
  if (result.status >= 300 && result.status < 400) {
    await result.body?.cancel();
    const location = result.headers.get('location');
    if (!location) throw unavailable();
    const target = new URL(location, original);
    if (target.origin !== original.origin || target.username || target.password)
      throw unavailable();
    result = await fetch(target, options);
  }
  if (
    result.status !== 200 ||
    !result.body ||
    result.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== mime ||
    Number(result.headers.get('content-length')) !== size
  ) {
    await result.body?.cancel();
    throw unavailable();
  }
  return { body: result.body, mime, size, extension };
}
