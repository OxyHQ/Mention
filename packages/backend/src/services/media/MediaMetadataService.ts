import {
  CLIPS_MIN_HEIGHT_TO_WIDTH,
  type MediaCaption,
  type MediaItem,
} from '@mention/shared-types';
import { normalizeInlineText, type ServiceAssetMetadata } from '@oxy.so/core';
import { isAbsoluteHttpUrl } from '../../utils/mediaResolver';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { logger } from '../../utils/logger';
import type { ApAttachment } from '../../connectors/activitypub/apMedia';

/**
 * Whether `id` is an **Oxy file id** rather than a raw remote URL.
 *
 * This is a DISCRIMINATOR, not one of the `CastError` guards the Postgres port
 * deletes, and the distinction matters: `MediaItem.id` legitimately holds either
 * an Oxy file id (native uploads, and federated media once the cache rewrote it)
 * or the origin URL of a federated item the cache never mirrored. `false` sends
 * the item down the "cannot ask Oxy about this" path, which is correct — not a
 * check being skipped.
 *
 * ## Why it asks about the URL and not about the id
 *
 * Oxy file ids are 24-char ObjectId hex for older files and `generatedId()`,
 * i.e. **uuid v7**, for newer ones, so BOTH shapes are live. A 24-char hex test
 * would answer `false` for every uuid asset, and the consequences would be
 * silent by construction: {@link MediaMetadataService.enrichFromOxy} would
 * return early with nothing to ask about, {@link MediaMetadataService.needsOxyRetry}
 * would say "nothing pending", and the BullMQ retry that exists precisely for
 * the ffprobe race would never fire. Every such video would keep NULL
 * `width`/`height`/`orientation` — and the Videos lane requires
 * `width > 0 AND height > 0` and an orientation match
 * (`utils/feedQueryBuilder.ts`), so the videos would be ABSENT from the lane.
 *
 * A widened id pattern would fix today and break at the next id migration. The
 * column holds exactly two things, and the OTHER one is self-describing: an
 * `http(s)` URL, which is how `utils/mediaResolver.ts` has always branched. So
 * ask that question instead, from the one place that owns it. Whatever id shape
 * Oxy mints next needs no change here.
 *
 * A blank ref is neither — `resolveMediaRef` maps it to an empty URL — so it is
 * excluded rather than sent to a batch lookup as an empty id.
 */
export function isOxyFileId(id: string): boolean {
  return typeof id === 'string' && id.trim().length > 0 && !isAbsoluteHttpUrl(id);
}

function positiveInt(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const n = Math.trunc(value);
  return n > 0 ? n : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value > 0 ? value : undefined;
}

/**
 * THE alt-text rule. Every path that can put an `alt` on a media item runs a
 * value through this and nothing else: the native write boundary
 * (`utils/mediaInput.ts`, which caps the length on top), the ActivityPub ingest
 * ({@link patchFromApAttachment}), the atproto ingest (`connectors/atproto/post.mapper.ts`)
 * and the one-shot backfill that cleans legacy rows.
 *
 * Alt text is a ONE-LINE label carrying whatever whitespace its author's client
 * (ours or a remote one) happened to send. Clients render text faithfully (React
 * Native Web maps `Text` to `white-space: pre-wrap`), so an embedded newline or a
 * run of spaces would be visible, hence the canonical inline normalizer rather
 * than a bare `.trim()`.
 *
 * It has to hold at the WRITE boundary, not just on the way out: a post's media
 * federates as it was stored, and a remote copy can never be repaired by a
 * backfill here.
 *
 * Returns undefined for a missing / non-string / whitespace-only value so the
 * caller omits the field instead of storing a blank one.
 */
export function normalizeAlt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const alt = normalizeInlineText(value);
  return alt.length > 0 ? alt : undefined;
}

/**
 * Copy persisted intrinsic fields from a raw stored/hydration object.
 *
 * The {@link normalizeAlt} call below is a READ BACKSTOP for legacy rows written
 * before the write boundary enforced the rule — NOT where the invariant lives.
 * Everything stored from now on is already normalized (see {@link normalizeAlt}).
 */
export function readPersistedMediaFields(raw: Record<string, unknown>): Partial<MediaItem> {
  const out: Partial<MediaItem> = {};
  const width = positiveInt(raw.width);
  const height = positiveInt(raw.height);
  const durationSec = positiveNumber(raw.durationSec);
  const aspectRatio = positiveNumber(raw.aspectRatio);
  // A stored row not yet copied to `byte_size` carries its size in the legacy column.
  const sizeBytes = positiveInt(raw.sizeBytes ?? raw.legacySizeBytes);

  if (width) out.width = width;
  if (height) out.height = height;
  if (durationSec !== undefined) out.durationSec = durationSec;
  if (aspectRatio !== undefined) out.aspectRatio = aspectRatio;
  if (sizeBytes) out.sizeBytes = sizeBytes;

  if (
    raw.orientation === 'portrait' ||
    raw.orientation === 'landscape' ||
    raw.orientation === 'square'
  ) {
    out.orientation = raw.orientation;
  }
  const alt = normalizeAlt(raw.alt);
  if (alt) out.alt = alt;
  if (typeof raw.mime === 'string' && raw.mime.trim().length > 0) out.mime = raw.mime.trim();
  if (typeof raw.hasAudio === 'boolean') out.hasAudio = raw.hasAudio;
  if (typeof raw.remoteUrl === 'string' && raw.remoteUrl.trim().length > 0)
    out.remoteUrl = raw.remoteUrl.trim();
  if (raw.cachedFromFederation === true) out.cachedFromFederation = true;
  // Oxy's stamp on the finished H.264 ladder: the resolver emits `hlsUrl` only
  // when it is here. Left off this list, every hydrated post lost it between
  // the row and the DTO, and every player was handed the uploaded original —
  // which an iPhone cannot decode when it is VP9.
  if (typeof raw.hlsReadyAt === 'string' && !Number.isNaN(Date.parse(raw.hlsReadyAt))) {
    out.hlsReadyAt = raw.hlsReadyAt;
  }
  if (typeof raw.posterRevision === 'string' && !Number.isNaN(Date.parse(raw.posterRevision))) {
    out.posterRevision = raw.posterRevision;
  }

  return out;
}

export function mergeMediaItem(existing: MediaItem, patch: Partial<MediaItem>): MediaItem {
  const merged: MediaItem = { ...existing };
  if (patch.width !== undefined) merged.width = patch.width;
  if (patch.height !== undefined) merged.height = patch.height;
  if (patch.durationSec !== undefined) merged.durationSec = patch.durationSec;
  if (patch.orientation !== undefined) merged.orientation = patch.orientation;
  if (patch.aspectRatio !== undefined) merged.aspectRatio = patch.aspectRatio;
  if (patch.sizeBytes !== undefined) merged.sizeBytes = patch.sizeBytes;
  if (patch.mime !== undefined) merged.mime = patch.mime;
  if (patch.hasAudio !== undefined) merged.hasAudio = patch.hasAudio;
  if (patch.hlsReadyAt !== undefined) merged.hlsReadyAt = patch.hlsReadyAt;
  if (patch.posterRevision !== undefined) merged.posterRevision = patch.posterRevision;
  if (patch.captions !== undefined) merged.captions = patch.captions;
  if (patch.remoteUrl !== undefined) merged.remoteUrl = patch.remoteUrl;
  if (patch.cachedFromFederation !== undefined)
    merged.cachedFromFederation = patch.cachedFromFederation;
  const alt = normalizeAlt(patch.alt);
  if (alt) merged.alt = alt;
  return merged;
}

/** Revision URLs resolve the current master, so older stamps also name the rejected ladder. */
export function isRejectedHlsGeneration(
  readyAt: string | undefined,
  rejectedAt: string | undefined,
): boolean {
  return (
    readyAt !== undefined &&
    rejectedAt !== undefined &&
    Date.parse(readyAt) <= Date.parse(rejectedAt)
  );
}

/**
 * The tracks of an Oxy answer, in the stored shape: an empty array when Oxy has
 * none (which clears the file's stored tracks), entries without a language,
 * label or ready time dropped.
 */
export function captionsFromOxy(asset: ServiceAssetMetadata): MediaCaption[] {
  const raw = (asset as { captions?: unknown }).captions;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): MediaCaption[] => {
    if (!entry || typeof entry !== 'object') return [];
    const { lang, label, auto, readyAt } = entry as Record<string, unknown>;
    if (typeof lang !== 'string' || lang.length === 0) return [];
    if (typeof readyAt !== 'string' || Number.isNaN(Date.parse(readyAt))) return [];
    return [
      {
        lang,
        label: typeof label === 'string' && label.trim().length > 0 ? label.trim() : lang,
        auto: auto === true,
        readyAt,
      },
    ];
  });
}

/** The custom poster's revision in an Oxy answer, or `undefined` for the automatic poster. */
function posterRevisionFromOxy(asset: ServiceAssetMetadata): string | undefined {
  const raw = (asset as { posterRevision?: unknown }).posterRevision;
  return typeof raw === 'string' && !Number.isNaN(Date.parse(raw)) ? raw : undefined;
}

function copyFromOxyAsset(item: MediaItem, asset: ServiceAssetMetadata): MediaItem {
  // A readiness generation owns its intrinsic metadata as well as its URL.
  const sourceGeneration = asset.hlsReadyAt ?? asset.hlsRejectedReadyAt;
  if (
    item.hlsReadyAt &&
    sourceGeneration &&
    Date.parse(sourceGeneration) < Date.parse(item.hlsReadyAt)
  )
    return item;
  const patch: Partial<MediaItem> = {};
  if (asset.width !== undefined) patch.width = asset.width;
  if (asset.height !== undefined) patch.height = asset.height;
  if (asset.durationSec !== undefined) patch.durationSec = asset.durationSec;
  if (asset.orientation !== undefined) patch.orientation = asset.orientation;
  if (asset.aspectRatio !== undefined) patch.aspectRatio = asset.aspectRatio;
  if (asset.size !== undefined) patch.sizeBytes = asset.size;
  // Oxy's probe of the file: whether it carries an audio track (absent until probed).
  const hasAudio = (asset as { hasAudio?: unknown }).hasAudio;
  if (typeof hasAudio === 'boolean') patch.hasAudio = hasAudio;
  // Oxy's own record of the finished H.264 ladder. Without it the resolver emits
  // no `hlsUrl` and every player falls back to the uploaded original, whatever
  // its codec — a VP9 or AV1 original plays nowhere on an iPhone.
  if (asset.hlsReadyAt !== undefined) patch.hlsReadyAt = asset.hlsReadyAt;
  const merged = mergeMediaItem(item, patch);
  // An absent ready stamp is not a rejection. Preserve newer generations.
  if (isRejectedHlsGeneration(merged.hlsReadyAt, asset.hlsRejectedReadyAt)) {
    delete merged.hlsReadyAt;
  }
  if (item.type === 'video') {
    // Oxy answered for this file, so what it does not report is gone. A video
    // that had tracks and has none now carries an empty set, which clears the
    // stored ones; one that never had any stays without the field. No poster
    // revision is the automatic poster.
    const captions = captionsFromOxy(asset);
    if (captions.length > 0 || (item.captions?.length ?? 0) > 0) merged.captions = captions;
    const posterRevision = posterRevisionFromOxy(asset);
    if (posterRevision) merged.posterRevision = posterRevision;
    else delete merged.posterRevision;
  }
  return merged;
}

/**
 * True when enrichment changed anything this service writes on a media row:
 * the intrinsic fields, the ladder stamp and the custom poster's revision. The
 * ONE comparison the retry job and the backfill both persist by, so a field
 * added here is persisted by both. Caption tracks live on the file
 * (`oxy_file_captions`) and are compared where they are written.
 */
export function mediaMetadataChanged(
  previous: readonly MediaItem[],
  next: readonly MediaItem[],
): boolean {
  return next.some((item, index) => {
    const prev = previous[index];
    return (
      item.width !== prev.width ||
      item.height !== prev.height ||
      item.durationSec !== prev.durationSec ||
      item.orientation !== prev.orientation ||
      item.aspectRatio !== prev.aspectRatio ||
      item.sizeBytes !== prev.sizeBytes ||
      item.hasAudio !== prev.hasAudio ||
      item.hlsReadyAt !== prev.hlsReadyAt ||
      item.posterRevision !== prev.posterRevision
    );
  });
}

/** AP Note attachment → intrinsic fields (pre-cache; Oxy wins on later enrich). */
export function patchFromApAttachment(attachment: ApAttachment): Partial<MediaItem> {
  const patch: Partial<MediaItem> = {};
  const width = positiveInt(attachment.width);
  const height = positiveInt(attachment.height);
  if (width) patch.width = width;
  if (height) patch.height = height;

  const durationRaw = attachment.duration;
  if (typeof durationRaw === 'number' && Number.isFinite(durationRaw) && durationRaw > 0) {
    patch.durationSec = durationRaw;
  } else if (typeof durationRaw === 'string') {
    const parsed = parseFloat(durationRaw);
    if (Number.isFinite(parsed) && parsed > 0) patch.durationSec = parsed;
  }

  // AP `attachment.name` is the alt text of a federated attachment.
  const alt = normalizeAlt(attachment.name);
  if (alt) patch.alt = alt;

  if (patch.width && patch.height && patch.orientation === undefined) {
    // Oxy's lines (`fileMediaMetadata.ts`): the portrait one is the line a tap
    // opens a video in Clips by.
    const ratio = patch.height / patch.width;
    if (ratio >= CLIPS_MIN_HEIGHT_TO_WIDTH) patch.orientation = 'portrait';
    else if (ratio <= 0.9) patch.orientation = 'landscape';
    else patch.orientation = 'square';
    patch.aspectRatio = patch.width / patch.height;
  }

  return patch;
}

export interface MediaMetadataEnrichment {
  items: MediaItem[];
  /** Explicit authoritative clears, keyed by file, never inferred from absence. */
  rejectedHls: ReadonlyMap<string, string>;
}

export class MediaMetadataService {
  /** Batch-resolve Oxy file ids and copy intrinsic metadata onto media items. */
  async enrichFromOxy(items: MediaItem[]): Promise<MediaItem[]> {
    return (await this.enrichFromOxyWithRejections(items)).items;
  }

  async enrichFromOxyWithRejections(items: MediaItem[]): Promise<MediaMetadataEnrichment> {
    const rejectedHls = new Map<string, string>();
    if (!Array.isArray(items) || items.length === 0) return { items, rejectedHls };

    const oxyIds = [...new Set(items.map((item) => item.id).filter(isOxyFileId))];
    if (oxyIds.length === 0) return { items, rejectedHls };

    let resolved: ServiceAssetMetadata[] = [];
    try {
      resolved = await getServiceOxyClient().assets.metadataByIds(oxyIds);
    } catch (error) {
      logger.warn('MediaMetadataService.enrichFromOxy failed', {
        error: error instanceof Error ? error.message : String(error),
        count: oxyIds.length,
      });
      return { items, rejectedHls };
    }

    for (const asset of resolved) {
      if (asset.hlsRejectedReadyAt) rejectedHls.set(asset.id, asset.hlsRejectedReadyAt);
    }
    const byId = new Map(resolved.map((entry) => [entry.id, entry]));
    const enriched = items.map((item) => {
      if (!isOxyFileId(item.id)) return item;
      const asset = byId.get(item.id);
      if (!asset) return item;
      return copyFromOxyAsset(item, asset);
    });
    return { items: enriched, rejectedHls };
  }

  /**
   * Resolve Oxy asset ids to their metadata, keyed by id, FAILING rather than
   * guessing: a failed lookup throws (`ServiceAssetMetadataError`), and an id
   * Oxy does not know is simply absent from the map.
   *
   * For a writer that must REFUSE media it cannot vouch for — the content
   * import, which attaches assets another service uploaded — rather than
   * {@link enrichFromOxy}'s best-effort, which keeps an item it could not
   * resolve.
   */
  async resolveOxyAssets(ids: readonly string[]): Promise<Map<string, ServiceAssetMetadata>> {
    const oxyIds = [...new Set(ids.filter(isOxyFileId))];
    if (oxyIds.length === 0) return new Map();
    const resolved = await getServiceOxyClient().assets.metadataByIds(oxyIds);
    return new Map(resolved.map((entry) => [entry.id, entry]));
  }

  /**
   * True when any Oxy-backed item is still missing what Oxy's probe fills in:
   * width/height for EVERY type, and a duration for a video — the same rule
   * `scripts/backfillMediaMetadata.ts` repairs by.
   *
   * It used to ask only about VIDEOS. Oxy probes images asynchronously too, so
   * an image whose inline enrichment beat the probe was never retried and kept
   * no dimensions for good — every image of National Geographic's Graph import
   * (2026-09-27) was stored without width/height, and the feed could reserve no
   * space for any of them.
   *
   * A video also waits for its HLS ladder: Oxy transcodes after the upload
   * returns, and the stamp is what lets players leave the uploaded original for
   * the H.264 ladder every browser decodes. A ladder that never finishes runs
   * out the job's attempts — the bounded give-up described on the job.
   */
  needsOxyRetry(items: MediaItem[]): boolean {
    return items.some(
      (item) =>
        isOxyFileId(item.id) &&
        (item.width === undefined ||
          item.height === undefined ||
          (item.type === 'video' &&
            (item.durationSec === undefined || item.hlsReadyAt === undefined))),
    );
  }
}

export const mediaMetadataService = new MediaMetadataService();
