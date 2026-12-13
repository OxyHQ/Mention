import { isAbsoluteHttpUrl } from '../../shared/url';
import { oxyCdnUrlClient } from '../../../utils/oxyCdnUrlClient';
import { logger } from '../../../utils/logger';
import { type BlobRef, pdsClient } from '../pds/pdsClient';

/**
 * Images a record embeds, uploaded to the account's repository as blobs
 * (`com.atproto.repo.uploadBlob`).
 *
 * Bluesky takes an image blob of at most 1,000,000 bytes. A post's images are
 * Oxy files; when the original is larger, Oxy's own renditions of it are tried,
 * widest first (`w2048`, `w1280`, `w640`, the variants Oxy's asset service
 * generates for every image). Those renditions are the re-encoding: the backend
 * has no image library, and Oxy already made them.
 *
 * The URLs are built from file ids by the Oxy SDK, a first-party host, so they
 * are fetched directly (core's `safeFetch` refuses first-party hosts by design),
 * with a deadline and a byte cap.
 */

/** Bluesky's limit on an image blob. */
export const MAX_IMAGE_BLOB_BYTES = 1_000_000;

/** Oxy's image renditions, widest first. */
const OXY_IMAGE_VARIANTS = ['w2048', 'w1280', 'w640'] as const;

const FETCH_TIMEOUT_MS = 20_000;

type Fetched =
  | { kind: 'ok'; bytes: Buffer; mimeType: string }
  | { kind: 'too_large' }
  | { kind: 'failed' };

/** GET `url` and read at most `maxBytes` of an image body. */
export async function fetchImage(url: string, maxBytes: number): Promise<Fetched> {
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: 'follow',
      headers: { Accept: 'image/*' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'failed' };
  }
  const mimeType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!response.ok || !mimeType.startsWith('image/') || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    return { kind: 'failed' };
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (declared > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    return { kind: 'too_large' };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { kind: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { kind: 'failed' };
  }
  return { kind: 'ok', bytes: Buffer.concat(chunks), mimeType };
}

/**
 * The bytes of an Oxy image under {@link MAX_IMAGE_BLOB_BYTES}: the original when
 * it fits, else the widest rendition that does. Null when none fits or the file
 * cannot be read. A media ref that is not an Oxy file id (an absolute URL) is
 * not uploaded.
 */
export async function oxyImageUnderLimit(
  ref: string,
  knownSize?: number,
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  if (!ref || isAbsoluteHttpUrl(ref)) return null;
  const variants: Array<string | undefined> = [
    ...(knownSize !== undefined && knownSize > MAX_IMAGE_BLOB_BYTES ? [] : [undefined]),
    ...OXY_IMAGE_VARIANTS,
  ];
  for (const variant of variants) {
    const url = oxyCdnUrlClient.assets.publicUrl(ref, variant);
    const fetched = await fetchImage(url, MAX_IMAGE_BLOB_BYTES);
    if (fetched.kind === 'ok') return { bytes: fetched.bytes, mimeType: fetched.mimeType };
    if (fetched.kind === 'failed' && variant === undefined) {
      logger.debug('[BlueskyOutbound] original image unreadable; trying renditions');
    }
  }
  return null;
}

/** Upload an Oxy image as a blob, or null when it cannot be brought under the limit. */
export async function uploadOxyImage(
  token: string,
  ref: string,
  knownSize?: number,
): Promise<BlobRef | null> {
  const image = await oxyImageUnderLimit(ref, knownSize);
  if (!image) return null;
  return pdsClient.uploadBlob(token, image.bytes, image.mimeType);
}

/** Upload an image at an absolute https URL (a link card's thumbnail), or null. */
export async function uploadImageUrl(token: string, url: string): Promise<BlobRef | null> {
  if (!url.startsWith('https://')) return null;
  const fetched = await fetchImage(url, MAX_IMAGE_BLOB_BYTES);
  if (fetched.kind !== 'ok') return null;
  return pdsClient.uploadBlob(token, fetched.bytes, fetched.mimeType);
}
