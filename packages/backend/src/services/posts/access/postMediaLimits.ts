import type { PostContent, StoredPostContent } from '@mention/shared-types';
import type { ServiceAssetMetadata } from '@oxy.so/core';
import { ApiError } from '../../../utils/error';
import type { RequestSafetyContext } from '../../../utils/safetyRequester';
import { mentionPlusEnforced, requireMentionPlus } from '../../accounts/mentionPlusFeatures';
import { mediaMetadataService } from '../../media/MediaMetadataService';
import { isOxyFileId } from './postMediaVisibility';

type MediaContent = Pick<PostContent | StoredPostContent, 'media' | 'variants'>;

const freeVideo = { seconds: 180, longEdge: 1280, shortEdge: 720 };
const plusVideo = { seconds: 20 * 60, longEdge: 1920, shortEdge: 1080 };

/** The HD upload quality's photo ceiling: a longer edge is an original, which needs Mention Plus. */
export const hdPhotoLongEdge = 2560;

/**
 * Whether the photo ceiling is held. Off until the apps people use encode their uploads at the
 * chosen upload quality (the web app and an Android release with Settings → Upload quality): until
 * then every app sends the photo as taken, and a phone's 4032 px photo would be refused from
 * anyone without Plus. Turn it on (a code change) once those apps are out.
 */
export const originalPhotoGate = { enforced: false };

const originalPhotoMessage = 'Original-quality photos require Mention Plus.';

function fitsVideo(
  durationSec: number,
  width: number,
  height: number,
  limits: typeof freeVideo,
): boolean {
  return (
    durationSec <= limits.seconds &&
    Math.max(width, height) <= limits.longEdge &&
    Math.min(width, height) <= limits.shortEdge
  );
}

function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0;
}

/** A photo Oxy measured past the HD ceiling; one it has not measured yet passes. */
function isOriginalPhoto({ width, height }: ServiceAssetMetadata): boolean {
  return (
    originalPhotoGate.enforced &&
    positive(width) &&
    positive(height) &&
    Math.max(width, height) > hdPhotoLongEdge
  );
}

function attachments(content: MediaContent) {
  return [...(content.media ?? []), ...(content.variants ?? []).flatMap((v) => v.media ?? [])];
}

async function resolveAttached(ids: string[]): Promise<Map<string, ServiceAssetMetadata>> {
  try {
    return await mediaMetadataService.resolveOxyAssets(ids);
  } catch {
    throw new ApiError(
      503,
      'Could not verify the attached files. Try again shortly.',
      'MEDIA_CHECK_UNAVAILABLE',
    );
  }
}

/** Apply Mention's publishing limits to Oxy's own measurements, after upload. */
export async function assertPostMediaLimits(
  req: RequestSafetyContext,
  contents: readonly MediaContent[],
  previousContent?: MediaContent,
): Promise<void> {
  if (!mentionPlusEnforced()) return;

  // An existing attachment may stay on an edited post. A fresh publish has
  // no previous content, including when publishing an existing server draft.
  const previous = new Set(
    previousContent ? attachments(previousContent).map(({ id, type }) => `${type}:${id}`) : [],
  );
  const incoming = contents
    .flatMap(attachments)
    .filter(({ id, type }) => !previous.has(`${type}:${id}`));
  if (incoming.length === 0) return;

  if (incoming.some(({ id, type }) => type === 'video' && !isOxyFileId(id))) {
    throw new ApiError(
      422,
      'Upload the video to attach it to a Mention post.',
      'VIDEO_UPLOAD_REQUIRED',
    );
  }
  const ids = [...new Set(incoming.map(({ id }) => id).filter(isOxyFileId))];
  if (ids.length === 0) return;
  const assets = await resolveAttached(ids);

  let videoNeedsPlus = false;
  let photoNeedsPlus = false;
  for (const id of ids) {
    const asset = assets.get(id);
    if (!asset || asset.status !== 'active') {
      throw new ApiError(422, 'An attached file is unavailable.', 'MEDIA_UNAVAILABLE');
    }
    // The MIME of the stored bytes is authoritative, even if a client sent
    // the file ID as a bare string or described a video as an image.
    if (asset.mime.startsWith('image/')) {
      if (isOriginalPhoto(asset)) photoNeedsPlus = true;
      continue;
    }
    if (!asset.mime.startsWith('video/')) continue;
    const { width, height, durationSec } = asset;
    if (!positive(width) || !positive(height) || !positive(durationSec)) {
      throw new ApiError(
        409,
        'The video is still processing. Try publishing again shortly.',
        'VIDEO_PROCESSING',
      );
    }
    if (!fitsVideo(durationSec, width, height, plusVideo)) {
      throw new ApiError(
        422,
        'Videos can be up to 20 minutes long and 1080p.',
        'VIDEO_LIMIT_EXCEEDED',
      );
    }
    if (!fitsVideo(durationSec, width, height, freeVideo)) videoNeedsPlus = true;
  }
  if (videoNeedsPlus) {
    await requireMentionPlus(req, 'Videos over 3 minutes or 720p require Mention Plus.');
  } else if (photoNeedsPlus) {
    await requireMentionPlus(req, originalPhotoMessage);
  }
}

/**
 * A story's own file and its photo layers: only the photo ceiling applies. Stories never had the
 * posts' video limits, and a file Oxy cannot find is left to the story's own checks.
 */
export async function assertStoryMediaLimits(
  req: RequestSafetyContext,
  mediaIds: readonly string[],
): Promise<void> {
  if (!mentionPlusEnforced()) return;
  const ids = [...new Set(mediaIds.filter(isOxyFileId))];
  if (ids.length === 0) return;
  const assets = await resolveAttached(ids);
  const original = [...assets.values()].some(
    (asset) => asset.mime.startsWith('image/') && isOriginalPhoto(asset),
  );
  if (original) await requireMentionPlus(req, originalPhotoMessage);
}
