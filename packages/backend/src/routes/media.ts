import { createHash } from 'node:crypto';
import type { OxyAuthRequest } from '@oxy.so/core/server';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { safetyRequesterFor } from '../utils/safetyRequester';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { IncomingMessage } from 'node:http';
import rateLimit from 'express-rate-limit';
import { logger } from '../utils/logger';
import { RedisStore } from '../middleware/rateLimitStore';
import { hashedIpKey } from '../utils/ipKey';
import {
  SsrfRejection,
  assertSafePublicUrl,
  safeFetch,
  type SafeFetchResult,
} from '@oxy.so/core/server';
import { mediaFetchOptions } from '../utils/mediaFetch';
import {
  MEDIA_VARIANT_AVATAR,
  MEDIA_VARIANT_FULL,
  MEDIA_VARIANT_THUMB,
} from '@mention/shared-types';
import { extractPosterFrame } from '../utils/videoPoster';
import { isHlsManifestBody, rewriteHlsManifest } from '../utils/hlsManifest';
import {
  HLS_SIGNATURE_PARAM,
  isSignedHlsComponent,
  signHlsComponentUrl,
} from '../utils/hlsSignature';
import {
  lookupCacheRow,
  bumpAccess,
  recordAccessAndMaybeEnqueue,
} from '../services/media/mediaCache/cacheStore';
import { decideProxyServe } from '../services/media/mediaCache/policy';
import {
  MEDIA_IMAGE_TYPE_PREFIX,
  contentTypeFamily,
  contentTypeFamilyFromString,
  isAllowedMediaType,
  isHlsManifestType,
} from '../services/media/mediaCache/mediaTypes';
import { cachedMediaCdnUrl, isMediaCacheEnabled } from '../services/media/mediaCache/oxyMediaStore';
import {
  isNegativelyCached,
  markNegativelyCached,
} from '../services/media/mediaCache/negativeCache';
import { classifyUpstreamStatus } from './mediaProxyStatus';
import { config } from '../config';
import { isRefusedMediaHost } from '../connectors/shared/blockedMediaHost';
import { isServedFromOriginOnly } from '../connectors/shared/originMedia';
import { metrics } from '../utils/metrics';
import { MEDIA_PROXY_UNCACHED } from '../utils/mediaResolver';
import { verifyGifMediaRequest } from '../services/media/gifLibrary/gifMediaProxy';
import { MEDIA_CACHE_TAG_HEADER, mediaResponseTags } from '../services/media/mediaEdgeTags';
import { scheduleRefusedMediaEdgePurge } from '../services/media/mediaEdgePurge';

const router = express.Router();

// This proxy has no trusted media assessment. A supervised request must not
// recover an excluded attachment by bypassing the post DTO and asking for bytes.
router.use(async (req: OxyAuthRequest, res: Response, next: NextFunction) => {
  if (!req.headers.authorization) return next();
  try {
    const resourceId = `media:${createHash('sha256').update(req.originalUrl).digest('hex')}`;
    const decision = await getServiceOxyClient().safety.contentAccess(
      { resourceId, classification: 'unrated' },
      safetyRequesterFor(req),
    );
    if (!decision.allowed) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.status(403).json({ code: 'CONTENT_UNAVAILABLE', reason: decision.reason });
    }
    return next();
  } catch {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.status(503).json({ code: 'CONTENT_POLICY_UNAVAILABLE' });
  }
});

// --- Tunables (named constants — no inline magic numbers) -------------------

/** Window for the proxy rate limiter. */
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
/** Max proxy requests per IP per window. Media-heavy feeds need a high budget. */
const RATE_LIMIT_MAX = 240;
/**
 * The same budget while media nobody asked for is left at its origin
 * (`FEDERATION_UNREQUESTED_MEDIA=enforce`): those images and videos, which the
 * CDN would otherwise serve, all come through here, ranged reads included, and
 * several readers can share one address.
 */
const ORIGIN_MEDIA_RATE_LIMIT_MAX = 600;
/**
 * Max SIGNED playlist-component requests (HLS segments and variant playlists)
 * per IP per window. These are requests only the proxy's own rewritten
 * playlists can produce, so the playlist that led to them already paid for
 * itself under {@link RATE_LIMIT_MAX} — and one federated video at a 2s segment
 * length is ~30 of them a minute, before the reel's preloading neighbours or a
 * household behind one NAT. Counted against the general budget, a single
 * reel session ran a viewer into 429s mid-video.
 */
const HLS_COMPONENT_RATE_LIMIT_MAX = 1200;

/** Idle socket timeout while streaming the body. */
const UPSTREAM_SOCKET_TIMEOUT_MS = 30_000;
/**
 * Absolute wall-clock ceiling for a single proxied request, independent of
 * socket activity. The idle timeout above resets on every byte, so a dribbling
 * upstream could otherwise pin a connection forever; this hard deadline tears
 * the request down regardless of how slowly bytes arrive, bounding the number
 * of file descriptors a single client can hold open.
 */
const MAX_REQUEST_DURATION_MS = 60_000;

/**
 * Hard cap on a single proxied response body. Applies to the streamed bytes:
 * if an upstream sends more than this we abort the stream. Generous enough for
 * fediverse video while bounding abuse.
 */
const MAX_CONTENT_BYTES = 256 * 1024 * 1024; // 256 MiB

/** Browser/CDN cache directive for successfully proxied media. */
export const MEDIA_CACHE_CONTROL = 'public, max-age=86400, immutable';

/**
 * The sized renders a caller may ask for via `?variant=`, and the ONLY values
 * this route will ever forward to the Oxy CDN.
 *
 * Deliberately just the three the media resolver emits rather than Oxy's whole
 * variant taxonomy: the value is appended to a `cloud.oxy.so` URL, so an
 * unvalidated one would let any caller mint arbitrary query strings against our
 * own CDN, and a variant nothing requests is a variant nothing should be able to
 * make us generate.
 */
const ALLOWED_MEDIA_VARIANTS: ReadonlySet<string> = new Set([
  MEDIA_VARIANT_THUMB,
  MEDIA_VARIANT_FULL,
  MEDIA_VARIANT_AVATAR,
]);

/**
 * Cache directive for a variant request we could NOT satisfy — the bytes are not
 * mirrored into Oxy yet, so we stream the full-size original in its place.
 *
 * Short and NOT `immutable`, unlike {@link MEDIA_CACHE_CONTROL}. The URL carries
 * a `variant`, so caching the original under it for a day would pin every client
 * to the full-size bytes long after the mirror lands and the sized render became
 * available — turning a temporary miss into a persistent one.
 */
const MEDIA_UNSIZED_VARIANT_CACHE_CONTROL = 'public, max-age=300';

/**
 * Root-relative path this router's proxy is mounted at, used to build the
 * rewritten URIs inside a proxied HLS playlist. Root-relative (not absolute) so
 * the segment urls follow whichever of our hosts served the playlist.
 */
const MEDIA_PROXY_PATH = '/media/proxy';

/**
 * Marks a component of a playlist that is served from its origin only, so it is
 * not queued for a copy either (the component's own URL names no post). Forging
 * it only stops a copy being queued.
 */
const HLS_ORIGIN_ONLY_PARAM = 'origin';

/**
 * Hard cap on a buffered HLS playlist. Far below {@link MAX_CONTENT_BYTES}
 * because a playlist is text: even a live stream with thousands of segments is
 * well under a megabyte, and unlike media bytes this one is held in memory to be
 * rewritten.
 */
const HLS_MANIFEST_MAX_BYTES = 8 * 1024 * 1024; // 8 MiB

/**
 * Cache directive for a rewritten playlist. Short and NOT `immutable`: a live
 * playlist is re-read to discover new segments, so it must stay revalidatable
 * (the segments it points at keep the long immutable directive above).
 */
const HLS_MANIFEST_CACHE_CONTROL = 'public, max-age=60';

/** Content type used for a rewritten playlist when the upstream declared none. */
const HLS_MANIFEST_CONTENT_TYPE = 'application/vnd.apple.mpegurl';

/**
 * The generic binary content type. Object stores serve HLS segments (`.ts`,
 * `.m4s`) under it — Bluesky's `video.cdn.bsky.app` does — so a correct playlist
 * points at bytes the media allowlist rejects. It is accepted ONLY for a request
 * carrying a valid playlist-component signature; see `utils/hlsSignature.ts`.
 */
const GENERIC_BINARY_CONTENT_TYPE = 'application/octet-stream';

// --- Poster endpoint tunables -----------------------------------------------

/**
 * Max requests per IP per window for the poster endpoint. Lower than the proxy
 * budget because each request spawns ffmpeg (CPU) and buffers up to
 * POSTER_MAX_FETCH_BYTES — far more expensive than a passthrough stream.
 */
const POSTER_RATE_LIMIT_MAX = 60;

/**
 * Hard cap on the remote-video PREFIX we download for frame extraction. We only
 * need enough bytes for ffmpeg to find a keyframe near the start (faststart MP4,
 * WebM, etc.); we never download the whole video. Bounds memory + bandwidth per
 * poster request.
 */
const POSTER_MAX_FETCH_BYTES = 24 * 1024 * 1024; // 24 MiB

/**
 * Absolute wall-clock ceiling for a single poster request (fetch + decode). The
 * upstream-fetch deadline; ffmpeg has its own internal timeout in videoPoster.
 */
const POSTER_MAX_REQUEST_DURATION_MS = 20_000;

/** Strong cache directive for a successfully extracted poster frame. */
export const POSTER_CACHE_CONTROL = 'public, max-age=604800, immutable';

/** Content type of the extracted poster frame. */
const POSTER_CONTENT_TYPE = 'image/jpeg';

/** Upstream content-type family the poster endpoint will accept (video only). */
const POSTER_REQUIRED_TYPE_PREFIX = 'video/';

// --- GIF media proxy tunables -----------------------------------------------

/**
 * Max requests per IP per window for the signed GIF media proxy. Higher than the
 * generic proxy budget because the picker grid renders many small GIF tiles per
 * page (each tile is its own request).
 */
const GIF_RATE_LIMIT_MAX = 600;

/**
 * Hard cap on a single GIF mp4 body. GIFs-as-mp4 are tiny; this mirrors the
 * import cap and bounds an abusive/oversized source.
 */
const GIF_MAX_CONTENT_BYTES = 32 * 1024 * 1024; // 32 MiB

/**
 * Cache directive for GIF media. The signed URL is content-stable (the HMAC is
 * over the upstream URL with no per-request token), so the same GIF resolves to
 * the same URL across responses and is safely long-cacheable + immutable.
 */
const GIF_MEDIA_CACHE_CONTROL = 'public, max-age=604800, immutable';

/** Content type we relay for GIF media (we only ever sign Klipy `.mp4` variants). */
const GIF_MEDIA_CONTENT_TYPE = 'video/mp4';

/**
 * Forces the browser to render relayed media inline (never as a navigable
 * document) and discourages it from treating the bytes as an active document —
 * defense-in-depth alongside the SVG rejection and `X-Content-Type-Options`.
 */
const MEDIA_CONTENT_DISPOSITION = 'inline';

const HTTP_STATUS = {
  OK: 200,
  PARTIAL_CONTENT: 206,
  NOT_MODIFIED: 304,
  FOUND: 302,
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PAYLOAD_TOO_LARGE: 413,
  RANGE_NOT_SATISFIABLE: 416,
  BAD_GATEWAY: 502,
} as const;

// --- Rate limiter (reuses the project Redis store pattern) ------------------

const mediaProxyStore = new RedisStore({
  prefix: 'rl:media-proxy:',
  windowMs: RATE_LIMIT_WINDOW_MS,
});

const mediaProxyRateLimiter = rateLimit({
  store: mediaProxyStore,
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: () =>
    config.federation.unrequestedMedia === 'enforce' ? ORIGIN_MEDIA_RATE_LIMIT_MAX : RATE_LIMIT_MAX,
  // This route is unauthenticated, so key strictly by IP. hashedIpKey
  // normalizes the IPv6 subnet before HMAC-hashing so a single client cannot
  // evade the limit by rotating within its prefix, and no raw IP hits Redis.
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: { error: 'Too many media proxy requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Signed HLS components get their own store and a higher ceiling (see
// HLS_COMPONENT_RATE_LIMIT_MAX). A distinct Redis prefix, like the poster's.
const mediaHlsComponentStore = new RedisStore({
  prefix: 'rl:media-hls:',
  windowMs: RATE_LIMIT_WINDOW_MS,
});

const mediaHlsComponentRateLimiter = rateLimit({
  store: mediaHlsComponentStore,
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: HLS_COMPONENT_RATE_LIMIT_MAX,
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: { error: 'Too many media proxy requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Chooses the budget a `/proxy` request is counted against. The signature is
 * VERIFIED here (an HMAC over the upstream url), not merely present, so the
 * higher ceiling cannot be claimed by adding a query parameter.
 */
const mediaProxyRouteRateLimiter = (req: Request, res: Response, next: NextFunction): void => {
  const rawUrl = req.query.url;
  const isSignedComponent =
    typeof rawUrl === 'string' && isSignedHlsComponent(rawUrl, req.query[HLS_SIGNATURE_PARAM]);
  const limiter = isSignedComponent ? mediaHlsComponentRateLimiter : mediaProxyRateLimiter;
  void limiter(req, res, next);
};

// Dedicated store + limiter for the poster endpoint. A distinct Redis prefix is
// REQUIRED so the poster and proxy limiters don't increment the same key and
// halve each other's budget (rate-limit-redis double-count). Lower max because
// each poster request spawns ffmpeg.
const mediaPosterStore = new RedisStore({
  prefix: 'rl:media-poster:',
  windowMs: RATE_LIMIT_WINDOW_MS,
});

const mediaPosterRateLimiter = rateLimit({
  store: mediaPosterStore,
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: POSTER_RATE_LIMIT_MAX,
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: { error: 'Too many media poster requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Dedicated store + limiter for the GIF media proxy. A distinct Redis prefix is
// REQUIRED so it does not share/halve another limiter's budget
// (rate-limit-redis double-count).
const gifMediaStore = new RedisStore({
  prefix: 'rl:media-gif:',
  windowMs: RATE_LIMIT_WINDOW_MS,
});

const gifMediaRateLimiter = rateLimit({
  store: gifMediaStore,
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: GIF_RATE_LIMIT_MAX,
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: { error: 'Too many GIF media requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// --- Helpers ----------------------------------------------------------------

/** Handle for an armed request deadline (see {@link withRequestDeadline}). */
interface RequestDeadline {
  /**
   * Abort signal passed to `safeFetch`. Firing the deadline
   * aborts it, tearing down the in-flight upstream request.
   */
  signal: AbortSignal;
  /**
   * Expose the live upstream response so the deadline can destroy it even while
   * streaming (the signal only aborts the request object, not the response body).
   * Called once the non-redirect response is in hand.
   */
  setActiveResponse: (response: IncomingMessage) => void;
  /** Abort the upstream request/response immediately, e.g. after client close. */
  abort: () => void;
}

/**
 * Arm an absolute wall-clock deadline for a single proxied/poster request
 * (Slowloris defense). The idle socket timeout used while streaming resets on
 * every byte, so a dribbling upstream could otherwise pin a connection forever;
 * this hard ceiling tears the request down regardless of activity.
 *
 * On expiry it aborts the in-flight upstream request (via the returned signal),
 * destroys the live upstream response if one was registered, then invokes
 * `onTimeout` with a `canRespond` flag: `true` when nothing has been sent yet
 * (the route should log AND emit its timeout status/body), `false` once a body is
 * in flight — in which case the route should only log and the helper destroys
 * `res`. The double-send guard is preserved.
 *
 * The timer is cleared on the single `res` 'close' event, which fires on every
 * terminal path. If that close is a premature client disconnect, the same event
 * also aborts the upstream work so a gone requester cannot keep sockets, buffers,
 * or poster ffmpeg jobs alive in the background.
 */
function withRequestDeadline(
  res: Response,
  maxMs: number,
  onTimeout: (canRespond: boolean) => void,
): RequestDeadline {
  const abortController = new AbortController();
  let activeResponse: IncomingMessage | null = null;

  const abortUpstream = (): void => {
    abortController.abort();
    if (activeResponse && !activeResponse.destroyed) activeResponse.destroy();
  };

  const deadlineTimer = setTimeout(() => {
    abortUpstream();
    const canRespond = !res.headersSent;
    onTimeout(canRespond);
    if (!canRespond && !res.writableEnded) {
      res.destroy();
    }
  }, maxMs);

  res.once('close', () => {
    clearTimeout(deadlineTimer);
    if (!res.writableEnded) {
      abortUpstream();
    }
  });

  return {
    signal: abortController.signal,
    setActiveResponse: (response: IncomingMessage): void => {
      activeResponse = response;
    },
    abort: abortUpstream,
  };
}

/** Relay a single upstream header to the client only when present. */
function relayHeader(res: Response, name: string, value: string | string[] | undefined): void {
  if (value === undefined) return;
  res.setHeader(name, value);
}

/**
 * Configure CORS for a PUBLIC, credential-less media response.
 *
 * The global middleware echoes a specific origin and sets
 * `Access-Control-Allow-Credentials: true`. Proxied media carries no cookies or
 * auth, so we widen access to `*` for any embedding origin — but `*` is invalid
 * alongside `Allow-Credentials: true`, so that header is removed here.
 */
function mediaCacheControl(res: Response, publicDirective: string): string {
  return res.req.headers.authorization ? 'private, no-store' : publicDirective;
}

function setPublicMediaCors(res: Response): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.removeHeader('Access-Control-Allow-Credentials');
  // Signal to shared caches that the ACAO value depends on the request Origin,
  // preventing a credentialed per-origin response from being served from the
  // same cache entry as this wildcard one.
  res.vary('Origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  // The global middleware sets no-store Pragma/Expires for non-federation paths;
  // strip them so the cacheable Cache-Control above is honored by intermediaries.
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
}

/**
 * Tag the response for Cloudflare (`services/media/mediaEdgeTags.ts`): by the
 * remote URL asked for and its host, plus the host a redirect ended on. A purge
 * names these tags, so it reaches every spelling, variant and API host of this
 * URL the edge may have cached. Set on every answer; Cloudflare strips it.
 */
function tagMediaResponse(res: Response, requestedUrl: string, finalUrl?: string): void {
  res.setHeader(MEDIA_CACHE_TAG_HEADER, mediaResponseTags(requestedUrl, finalUrl).join(','));
}

/**
 * The media headers a successful answer sets BEFORE its first byte. An error
 * sent after them must take them back: a 502 that kept `public, max-age=86400,
 * immutable` (and the media's `Content-Type` and `Content-Length`) would be a
 * cacheable error, pinned at Cloudflare's edge for a day under the media's URL.
 */
const MEDIA_SUCCESS_HEADERS = [
  'Content-Type',
  'Content-Length',
  'Content-Range',
  'Content-Disposition',
  'Accept-Ranges',
  'ETag',
  'Last-Modified',
  'Access-Control-Allow-Origin',
  'Cross-Origin-Resource-Policy',
] as const;

/**
 * Answer an error that may follow a success's headers (an upstream that fails
 * before its first byte, the request deadline): never cacheable, and none of
 * the media's own headers.
 */
function sendUncacheableError(res: Response, status: number, body: { error: string }): void {
  for (const header of MEDIA_SUCCESS_HEADERS) res.removeHeader(header);
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json(body);
}

/**
 * Read at most `maxBytes` from an upstream response into a single Buffer. Once
 * the cap is hit the upstream socket is destroyed (we have enough of the prefix)
 * — this is intentional for the poster path, where a keyframe lives near the
 * start of a faststart container and the full video is never needed.
 *
 * Rejects on socket idle timeout or stream error. The returned buffer may be
 * shorter than `maxBytes` (the whole resource was smaller) — that is fine.
 */
function readBoundedPrefix(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (buf: Buffer): void => {
      if (settled) return;
      settled = true;
      resolve(buf);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (!response.destroyed) response.destroy();
      reject(error);
    };

    response.setTimeout(UPSTREAM_SOCKET_TIMEOUT_MS, () => {
      fail(new Error('upstream socket idle timeout'));
    });

    response.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= maxBytes) {
        // Enough of the prefix captured; stop pulling bytes.
        if (!response.destroyed) response.destroy();
        finish(Buffer.concat(chunks, Math.min(total, maxBytes)));
      }
    });
    response.on('end', () => finish(Buffer.concat(chunks, total)));
    response.on('error', (error: Error) => {
      // A destroy() triggered by hitting the cap surfaces here as an error after
      // we've already resolved; `settled` guards against rejecting in that case.
      fail(error);
    });
  });
}

/** Thrown by {@link readWholeBody} when a body exceeds its cap. */
class BodyTooLargeError extends Error {}

/**
 * Read an ENTIRE upstream body into a Buffer, rejecting with
 * {@link BodyTooLargeError} the moment it exceeds `maxBytes`.
 *
 * Distinct from {@link readBoundedPrefix}, which stops at the cap and resolves
 * with what it has. Truncation is right for poster extraction (a keyframe lives
 * near the start) and wrong here: half a playlist is not a playlist, and
 * rewriting one would emit a manifest whose final URI is silently cut in two.
 */
function readWholeBody(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      if (!response.destroyed) response.destroy();
      reject(error);
    };

    response.setTimeout(UPSTREAM_SOCKET_TIMEOUT_MS, () => {
      fail(new Error('upstream socket idle timeout'));
    });

    response.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(new BodyTooLargeError(`body exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    response.on('error', (error: Error) => fail(error));
  });
}

/** What a playlist's own request says about each component it names. */
interface ComponentMarks {
  /** Served from its origin only ({@link HLS_ORIGIN_ONLY_PARAM}). */
  originOnly: boolean;
  /** Asked for with `MEDIA_PROXY_UNCACHED`: nothing of it is queued either. */
  uncached: boolean;
}

/**
 * Build the url a client should fetch in place of one URI found in a playlist:
 * this proxy, plus a signature marking the target as a component of a playlist
 * we fetched and rewrote ourselves. The signature is what later permits the
 * `application/octet-stream` segments object stores serve, without relaxing the
 * content-type policy for any other caller.
 */
function buildSignedProxyUrl(absoluteUrl: string, marks: ComponentMarks): string {
  const params = new URLSearchParams({ url: absoluteUrl });
  const signature = signHlsComponentUrl(absoluteUrl);
  if (signature) params.set(HLS_SIGNATURE_PARAM, signature);
  if (marks.originOnly) params.set(HLS_ORIGIN_ONLY_PARAM, '1');
  if (marks.uncached) params.set(MEDIA_PROXY_UNCACHED.param, MEDIA_PROXY_UNCACHED.value);
  return `${MEDIA_PROXY_PATH}?${params.toString()}`;
}

/**
 * Serve an HLS playlist with every URI it contains rewritten to point back
 * through this proxy, so segments, variant playlists and keys keep the SSRF
 * guard, the size caps, the rate limiter and the negative cache that a direct
 * CDN fetch would bypass. The rationale in full is in `utils/hlsManifest.ts`.
 *
 * The playlist is buffered rather than streamed — it has to be, to be rewritten
 * — under its own tight cap, well below the streaming-body cap that applies to
 * actual media.
 */
async function serveRewrittenHlsManifest(
  rawUrl: string,
  upstream: SafeFetchResult,
  deadline: RequestDeadline,
  res: Response,
  marks: ComponentMarks,
): Promise<void> {
  let source = upstream;

  // The client sent a Range, we forwarded it, and the upstream honoured it. A
  // partial playlist cannot be rewritten, and byte offsets into the original are
  // meaningless once the body changes — so fetch the whole playlist (same
  // SSRF-validated helper, redirects re-validated per hop) and answer 200, which
  // RFC 9110 §14.2 permits a server to do for any range request.
  if (source.response.statusCode === HTTP_STATUS.PARTIAL_CONTENT) {
    source.response.destroy();
    try {
      source = await safeFetch(rawUrl, mediaFetchOptions(deadline.signal));
      deadline.setActiveResponse(source.response);
    } catch (error) {
      if (res.headersSent || res.writableEnded) return;
      logger.warn('[MediaProxy] HLS full-playlist refetch failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream media unavailable' });
      return;
    }
    if (source.response.statusCode !== HTTP_STATUS.OK) {
      source.response.destroy();
      logger.warn('[MediaProxy] HLS full-playlist refetch returned non-OK', {
        status: source.response.statusCode,
      });
      res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream media unavailable' });
      return;
    }
  }

  let body: Buffer;
  try {
    body = await readWholeBody(source.response, HLS_MANIFEST_MAX_BYTES);
  } catch (error) {
    if (res.headersSent || res.writableEnded) return;
    if (error instanceof BodyTooLargeError) {
      logger.warn('[MediaProxy] HLS playlist exceeds cap', { maxBytes: HLS_MANIFEST_MAX_BYTES });
      res.status(HTTP_STATUS.PAYLOAD_TOO_LARGE).json({ error: 'Upstream media too large' });
      return;
    }
    logger.warn('[MediaProxy] Failed to read HLS playlist', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream media unavailable' });
    return;
  }

  const manifest = body.toString('utf8');
  if (!isHlsManifestBody(manifest)) {
    // Declared as a playlist but is not one. Rewriting would be meaningless and
    // relaying it would put arbitrary upstream text behind a media content type.
    logger.warn('[MediaProxy] Upstream HLS content type carries a non-playlist body');
    res
      .status(HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE)
      .json({ error: 'Upstream is not a supported media type' });
    return;
  }

  // Relative URIs resolve against the url the playlist was actually fetched
  // from, so the base must be the post-redirect `finalUrl`, not the requested one.
  const rewritten = rewriteHlsManifest(manifest, source.finalUrl, (component) =>
    buildSignedProxyUrl(component, marks),
  );

  res.setHeader(
    'Content-Type',
    source.response.headers['content-type'] ?? HLS_MANIFEST_CONTENT_TYPE,
  );
  res.setHeader('Cache-Control', mediaCacheControl(res, HLS_MANIFEST_CACHE_CONTROL));
  setPublicMediaCors(res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', MEDIA_CONTENT_DISPOSITION);
  // Ranges cannot be honoured on a body we generate, and the upstream's own
  // validators describe the ORIGINAL bytes, so neither is relayed. Express
  // derives an ETag from the rewritten body instead.
  res.setHeader('Accept-Ranges', 'none');
  res.status(HTTP_STATUS.OK).send(Buffer.from(rewritten, 'utf8'));
}

/**
 * Read a caller-supplied `?variant=`, returning it only when it is one we are
 * willing to forward ({@link ALLOWED_MEDIA_VARIANTS}). Anything else — absent,
 * repeated, or unrecognised — yields `undefined`, which serves the media
 * un-sized exactly as before rather than failing the request: a variant is an
 * optimisation, and refusing to render a post over one would be a worse outcome
 * than rendering it large.
 */
function readRequestedVariant(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return ALLOWED_MEDIA_VARIANTS.has(raw) ? raw : undefined;
}

/**
 * The variant to ask Oxy's CDN for, given what the caller wanted and what the
 * cached object actually is.
 *
 * IMAGES only. Oxy's variant taxonomy is an image one — asking for a `w320` of a
 * video or audio object is meaningless, and the media resolver cannot tell the
 * two apart because it resolves a bare reference with no type beside it. The
 * content type recorded on the cache row can, so the guard lives here, where it
 * is known.
 */
function cdnVariantFor(
  variant: string | undefined,
  cachedContentType: string | undefined,
): string | undefined {
  if (!variant) return undefined;
  return contentTypeFamilyFromString(cachedContentType).startsWith(MEDIA_IMAGE_TYPE_PREFIX)
    ? variant
    : undefined;
}

/** What the cache front did with a proxy request. */
interface CacheFront {
  /** The response was sent: a redirect to the cached Oxy object. */
  served: boolean;
  /** The media is served from its origin only: no copy was queued. */
  originOnly: boolean;
}

const NOT_SERVED: CacheFront = { served: false, originOnly: false };

/**
 * Consult the federated-media cache for a proxy request.
 *
 * `served` means the request was fully handled by redirecting to the cached
 * Oxy object (our CDN then serves the bytes, at `variant` size when one was
 * asked for and the object is an image). Otherwise the caller falls through to
 * the existing remote-stream behaviour; in that case this function has already
 * recorded activity (bumping `lastAccessedAt` and enqueuing a cache job when
 * appropriate) WITHOUT blocking the response.
 *
 * With `FEDERATION_UNREQUESTED_MEDIA=enforce`, media left at its origin
 * (`isServedFromOriginOnly`, or a component of such a playlist) is never queued.
 * An `uncached` request (`MEDIA_PROXY_UNCACHED`) is served from a copy that
 * exists and otherwise writes nothing.
 *
 * Never throws: any cache-layer failure degrades to the remote-stream fallback,
 * preserving the proxy's current behaviour as the safety net.
 */
async function tryServeFromCache(
  remoteUrl: string,
  variant: string | undefined,
  originComponent: boolean,
  uncached: boolean,
  res: Response,
): Promise<CacheFront> {
  try {
    const row = await lookupCacheRow(remoteUrl);
    const decision = decideProxyServe(row);

    if (decision.action === 'serve-from-oxy') {
      const oxyUrl = cachedMediaCdnUrl(
        decision.oxyFileId,
        cdnVariantFor(variant, row?.contentType),
      );
      if (row?.accessRefreshDue) void bumpAccess(remoteUrl);
      setPublicMediaCors(res);
      res.setHeader('Cache-Control', mediaCacheControl(res, MEDIA_CACHE_CONTROL));
      res.redirect(HTTP_STATUS.FOUND, oxyUrl);
      return { served: true, originOnly: false };
    }

    if (uncached) return { served: false, originOnly: true };

    if (decision.action === 'stream-and-enqueue') {
      if (
        config.federation.unrequestedMedia === 'enforce' &&
        (originComponent || (await isServedFromOriginOnly(remoteUrl)))
      ) {
        metrics.incrementCounter('media_proxy_origin_only_total', 1, {
          component: String(originComponent),
        });
        return { served: false, originOnly: true };
      }
      void recordAccessAndMaybeEnqueue(remoteUrl).catch((error: unknown) => {
        logger.debug('[MediaProxy] Cache enqueue failed', {
          reason: error instanceof Error ? error.message : 'unknown',
        });
      });
    } else if (row?.accessRefreshDue) {
      // stream-only (pending/failed): keep the entry warm, no enqueue.
      void bumpAccess(remoteUrl);
    }
    return NOT_SERVED;
  } catch (error) {
    // Cache layer unavailable (the row lookup failed) — fall back to streaming
    // from the remote upstream, which is the existing behaviour.
    //
    // WARN, not debug: the fallback is what makes this survivable, and it is not
    // always available. A URL the negative cache already knows is dead upstream
    // is answered 404 a few lines below, so a silent failure here shows the
    // viewer "Video unavailable" for media we DO hold a mirrored copy of. That
    // is exactly how the inert cache front stayed invisible for so long.
    logger.warn('[MediaProxy] Cache front failed; streaming from remote', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return NOT_SERVED;
  }
}

/**
 * Answer 403 for media on a host federation policy blocks, under
 * `FEDERATION_UNREQUESTED_MEDIA=enforce`: media left at its origin exists only
 * through these routes, so a block has to stop them too. `url` is the one
 * checked (the requested URL, or where its redirect led). The refusal is
 * `no-store`, but Cloudflare may still hold an answer from before the block, so
 * the host is purged from the edge too (once a day per host).
 */
function refuseBlockedHost(
  requestedUrl: string,
  url: string,
  endpoint: 'proxy' | 'poster',
  res: Response,
): boolean {
  if (!isRefusedMediaHost(url)) return false;
  metrics.incrementCounter('media_proxy_blocked_host_total', 1, { endpoint });
  scheduleRefusedMediaEdgePurge(requestedUrl, url);
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'URL not permitted' });
  return true;
}

/**
 * Consult the federated-media cache for a poster request. Returns `true` (and
 * redirects to the cached poster in Oxy) when one exists; otherwise `false` so
 * the caller falls through to on-demand ffmpeg extraction. Never throws.
 */
async function tryServePosterFromCache(remoteUrl: string, res: Response): Promise<boolean> {
  try {
    const row = await lookupCacheRow(remoteUrl);
    if (!row?.posterFileId) return false;

    const oxyUrl = cachedMediaCdnUrl(row.posterFileId);
    if (row.accessRefreshDue) void bumpAccess(remoteUrl);
    setPublicMediaCors(res);
    res.setHeader('Cache-Control', mediaCacheControl(res, POSTER_CACHE_CONTROL));
    res.redirect(HTTP_STATUS.FOUND, oxyUrl);
    return true;
  } catch (error) {
    logger.debug('[MediaPoster] Cached poster lookup failed; extracting on demand', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return false;
  }
}

function shouldNegativeCacheClientError(
  status: number,
  hasRequestSpecificUpstreamHeaders: boolean,
): boolean {
  if (hasRequestSpecificUpstreamHeaders) return false;

  // Only memo stable "this asset is unavailable" statuses. Avoid transient or
  // request-specific 4xx such as 400 (malformed Range/conditional validators) and
  // 429 (remote rate limiting), which could otherwise poison the URL-only cache.
  return status === 401 || status === 403 || status === 404 || status === 410 || status === 451;
}

// --- Route ------------------------------------------------------------------

/**
 * GET /media/proxy?url=<url-encoded absolute http(s) media URL>[&variant=<size>]
 *
 * Public, unauthenticated. Streams remote fediverse media (image/video/audio)
 * through our origin so the browser sees same-origin (CORS-safe), cacheable,
 * range-seekable bytes instead of hot-linking third-party CDNs.
 *
 * `variant` asks for a SIZED render of a remote image
 * ({@link ALLOWED_MEDIA_VARIANTS}) so a feed card is not made to download a
 * multi-megabyte original to fill a small box. We never resize here: the resize
 * belongs to Oxy's existing image pipeline, so the variant is honoured by
 * redirecting to the sized `cloud.oxy.so` render of the object once the remote
 * bytes have been mirrored, and ignored (original streamed, briefly cached)
 * until then. Doing it in-process instead would mean an ffmpeg/sharp pass per
 * impression: nothing caches in front of this origin, so that cost would be paid
 * again for every viewer of every post.
 *
 * SECURITY: the caller-supplied URL is validated by `assertSafePublicUrl` BEFORE
 * it can reach any side effect (see below), and every upstream request —
 * including hop 0 and each redirect hop — is validated the same way inside
 * `safeFetch` before a socket is opened, with the TCP
 * connection pinned to the validated IP. A blocked target surfaces as an
 * `SsrfRejection` and maps to 403.
 */
router.get(
  '/proxy',
  mediaProxyRouteRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: 'Missing required "url" query parameter' });
      return;
    }

    // --- Validate BEFORE the URL can become durable state ---
    // The cache front below keys `FederatedMediaCache` rows on this string, and
    // `recordAccessAndMaybeEnqueue` UPSERTS one for a URL it has never seen. That
    // made an unauthenticated caller able to write a row per arbitrary string —
    // rows that nothing in the media cache ever deletes (eviction clears the S3
    // object and keeps the row) — and every junk row then consumed worker slots and
    // four backoff-spaced fetch attempts, starving genuine federated media.
    //
    // Validating here means only a syntactically valid, publicly-resolvable http(s)
    // URL can reach the cache store or the worker queue. The result is handed to
    // `safeFetch` below (`validated`) so hop 0 reuses it: this endpoint
    // keeps exactly ONE DNS resolution per request, and redirect hops are still
    // resolved and re-validated individually.
    const initialGuard = await assertSafePublicUrl(rawUrl);
    if (!initialGuard.ok) {
      logger.warn('[MediaProxy] Rejected media URL before cache lookup', {
        reason: initialGuard.reason,
      });
      res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'URL not permitted' });
      return;
    }
    tagMediaResponse(res, rawUrl);
    if (refuseBlockedHost(rawUrl, rawUrl, 'proxy', res)) return;

    // --- Activity-based cache front (only when the cache is enabled) ---
    // When the federated media cache is disabled it is COMPLETELY INERT: we touch
    // FederatedMediaCache ZERO times (no lookup, no access bump, no enqueue) and
    // fall straight through to the remote stream below — the pre-cache behaviour.
    //
    // When enabled: if this URL is already cached in Oxy, redirect so our CDN serves
    // the bytes; otherwise stream from remote (below) AND record activity to
    // (re)cache it. The CDN honours Range against the byte-identical mirrored
    // original, so a seek can use the same cached copy as a full request.
    const rangeHeader = req.headers.range;
    const hasRange = typeof rangeHeader === 'string' && rangeHeader.length > 0;
    const hasConditionalHeader =
      typeof req.headers['if-none-match'] === 'string' ||
      typeof req.headers['if-modified-since'] === 'string';
    const hasRequestSpecificUpstreamHeaders = hasRange || hasConditionalHeader;

    // An optional request for a SIZED render of the media (see
    // {@link ALLOWED_MEDIA_VARIANTS}). Honoured only on the cached path below,
    // where Oxy's variant pipeline can produce it; a miss streams the original.
    const requestedVariant = readRequestedVariant(req.query.variant);
    // A ranged variant URL resolves to original bytes. Keep that redirect out
    // of the cache entry used by a full request for the resized image.
    if (requestedVariant) res.vary('Range');

    const originComponent =
      req.query[HLS_ORIGIN_ONLY_PARAM] === '1' &&
      isSignedHlsComponent(rawUrl, req.query[HLS_SIGNATURE_PARAM]);
    const uncached = req.query[MEDIA_PROXY_UNCACHED.param] === MEDIA_PROXY_UNCACHED.value;
    let originOnly = uncached;
    if (isMediaCacheEnabled()) {
      // Byte offsets refer to the original, never an image rendition.
      const front = await tryServeFromCache(
        rawUrl,
        hasRange ? undefined : requestedVariant,
        originComponent,
        uncached,
        res,
      );
      if (front.served) return;
      originOnly ||= front.originOnly;
    }

    // --- Negative cache short-circuit ---
    // Check this only after the normal cache front has had a chance to serve
    // requests, so a stale negative marker can never suppress already cached media.
    // URL-only negative entries are also skipped for ranged/conditional requests:
    // those forwarded headers can make an otherwise valid upstream reply with a
    // request-specific 4xx/304/416 and must not poison or consume the URL cache.
    if (!hasRequestSpecificUpstreamHeaders && (await isNegativelyCached(rawUrl))) {
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Upstream media unavailable' });
      return;
    }

    const extras = {
      range: hasRange && typeof rangeHeader === 'string' ? rangeHeader : undefined,
      ifNoneMatch:
        typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined,
      ifModifiedSince:
        typeof req.headers['if-modified-since'] === 'string'
          ? req.headers['if-modified-since']
          : undefined,
    };

    // Absolute request deadline (Slowloris defense): hard wall-clock ceiling that
    // tears the request down regardless of socket activity.
    const deadline = withRequestDeadline(res, MAX_REQUEST_DURATION_MS, (canRespond) => {
      logger.warn('[MediaProxy] Aborting request past absolute deadline', {
        maxMs: MAX_REQUEST_DURATION_MS,
      });
      if (canRespond) {
        sendUncacheableError(res, HTTP_STATUS.BAD_GATEWAY, { error: 'Upstream media timed out' });
      }
    });

    let upstream: SafeFetchResult;
    try {
      upstream = await safeFetch(rawUrl, mediaFetchOptions(deadline.signal, extras, initialGuard));
    } catch (error) {
      // The deadline timer may already have responded (it aborts the in-flight
      // request, which surfaces here as an AbortError); don't double-send.
      if (res.headersSent || res.writableEnded) {
        return;
      }
      if (error instanceof SsrfRejection) {
        logger.warn('[MediaProxy] Rejected redirect target', { reason: error.message });
        res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'URL not permitted' });
        return;
      }
      // A connection/network failure (DNS, refused, reset, headers timeout). This
      // is a genuine gateway problem → 502. Memo it under a SHORT TTL so a remote
      // that is briefly unreachable isn't re-dialed on every feed render, while
      // still recovering quickly if the blip was transient.
      logger.warn('[MediaProxy] Upstream fetch failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      void markNegativelyCached(rawUrl, 'connection-error');
      res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream media unavailable' });
      return;
    }

    const { response } = upstream;
    // Expose the live response to the deadline timer so it can be torn down even
    // while streaming (the signal only aborts the request object, not the body).
    deadline.setActiveResponse(response);
    if (refuseBlockedHost(rawUrl, upstream.finalUrl, 'proxy', res)) {
      response.destroy();
      return;
    }
    tagMediaResponse(res, rawUrl, upstream.finalUrl);
    const upstreamStatus = response.statusCode ?? HTTP_STATUS.BAD_GATEWAY;
    const statusClass = classifyUpstreamStatus(upstreamStatus);

    // 304 from a conditional request: relay validators, no body.
    if (statusClass === 'not-modified') {
      response.resume();
      relayHeader(res, 'ETag', response.headers.etag);
      relayHeader(res, 'Last-Modified', response.headers['last-modified']);
      res.setHeader('Cache-Control', mediaCacheControl(res, MEDIA_CACHE_CONTROL));
      setPublicMediaCors(res);
      res.status(HTTP_STATUS.NOT_MODIFIED).end();
      return;
    }

    // 416 Range Not Satisfiable: relay the Content-Range so the client can adjust.
    if (statusClass === 'range-not-satisfiable') {
      response.resume();
      relayHeader(res, 'Content-Range', response.headers['content-range']);
      res.status(HTTP_STATUS.RANGE_NOT_SATISFIABLE).end();
      return;
    }

    // Client-class (4xx) upstream: the remote asset was deleted, made private, or
    // is hotlink-protected. That is NOT a gateway fault — answer 404, log at debug
    // (expected, high-volume), and negative-cache the URL so we stop re-fetching a
    // known-dead asset on every feed render.
    if (statusClass === 'client-error') {
      response.resume();
      logger.debug('[MediaProxy] Upstream returned client-error status', {
        status: upstreamStatus,
      });
      if (shouldNegativeCacheClientError(upstreamStatus, hasRequestSpecificUpstreamHeaders)) {
        void markNegativelyCached(rawUrl, 'client-error');
      }
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Upstream media unavailable' });
      return;
    }

    // Genuine upstream 5xx / unrelayable status: a real gateway problem → 502. NOT
    // negative-cached because it may be transient.
    if (statusClass !== 'media') {
      response.resume();
      logger.warn('[MediaProxy] Upstream returned server-error status', { status: upstreamStatus });
      res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream media unavailable' });
      return;
    }

    const family = contentTypeFamily(response.headers);

    // HLS playlist: rewrite its URIs back through this proxy instead of relaying
    // it. See `utils/hlsManifest.ts` for why a playlist can never be passed
    // through verbatim.
    if (isHlsManifestType(family)) {
      await serveRewrittenHlsManifest(rawUrl, upstream, deadline, res, { originOnly, uncached });
      return;
    }

    // Content-type gate: only relay image/video/audio — plus, for a request whose
    // signature proves it is a component of a playlist this proxy itself rewrote,
    // the generic binary type object stores use for HLS segments.
    const isSignedPlaylistComponent = isSignedHlsComponent(rawUrl, req.query[HLS_SIGNATURE_PARAM]);
    const isRelayableType =
      isAllowedMediaType(family) ||
      (isSignedPlaylistComponent && family === GENERIC_BINARY_CONTENT_TYPE);
    if (!isRelayableType) {
      response.destroy();
      logger.warn('[MediaProxy] Rejected non-media content type', {
        contentType: family || 'unknown',
      });
      res
        .status(HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE)
        .json({ error: 'Upstream is not a supported media type' });
      return;
    }

    // Reject over-large declared bodies up front (streamed bytes are also capped).
    // The upstream answered fine (200/206) — this is OUR policy rejecting an
    // oversized body, so it is 413 Payload Too Large, not a 502 gateway error.
    const declaredLength = Number(response.headers['content-length']);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_CONTENT_BYTES) {
      response.destroy();
      logger.warn('[MediaProxy] Upstream body exceeds cap', { declaredLength });
      res.status(HTTP_STATUS.PAYLOAD_TOO_LARGE).json({ error: 'Upstream media too large' });
      return;
    }

    // --- Relay response headers (public, cacheable, range-aware) ---
    res.setHeader('Content-Type', response.headers['content-type'] ?? 'application/octet-stream');
    // A variant was asked for and we are answering with the original, so this
    // response must expire quickly instead of pinning the client to the full-size
    // bytes under a URL that will start resolving to a sized render.
    res.setHeader(
      'Cache-Control',
      mediaCacheControl(
        res,
        // Media served from its origin only gets no sized render to wait for.
        requestedVariant && !originOnly ? MEDIA_UNSIZED_VARIANT_CACHE_CONTROL : MEDIA_CACHE_CONTROL,
      ),
    );
    setPublicMediaCors(res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', MEDIA_CONTENT_DISPOSITION);
    res.setHeader('Accept-Ranges', response.headers['accept-ranges'] ?? 'bytes');
    relayHeader(res, 'Content-Length', response.headers['content-length']);
    relayHeader(res, 'Content-Range', response.headers['content-range']);
    relayHeader(res, 'ETag', response.headers.etag);
    relayHeader(res, 'Last-Modified', response.headers['last-modified']);

    res.status(
      upstreamStatus === HTTP_STATUS.PARTIAL_CONTENT ? HTTP_STATUS.PARTIAL_CONTENT : HTTP_STATUS.OK,
    );

    // --- Stream the body (never buffer whole videos) ---
    response.setTimeout(UPSTREAM_SOCKET_TIMEOUT_MS, () => {
      response.destroy(new Error('upstream socket idle timeout'));
    });

    let streamedBytes = 0;
    let aborted = false;

    response.on('data', (chunk: Buffer) => {
      streamedBytes += chunk.length;
      if (streamedBytes > MAX_CONTENT_BYTES && !aborted) {
        aborted = true;
        logger.warn('[MediaProxy] Aborting stream past size cap', { streamedBytes });
        response.destroy();
        res.destroy();
      }
    });

    response.on('error', (error: Error) => {
      logger.warn('[MediaProxy] Upstream stream error', { reason: error.message });
      if (!res.headersSent) {
        sendUncacheableError(res, HTTP_STATUS.BAD_GATEWAY, { error: 'Upstream media unavailable' });
      } else {
        res.destroy();
      }
    });

    // If the client disconnects, tear down the upstream socket to free resources.
    res.on('close', () => {
      if (!response.destroyed) response.destroy();
    });

    response.pipe(res);
  },
);

/**
 * GET /media/poster?url=<url-encoded absolute http(s) video URL>
 *
 * Public, unauthenticated. Returns a single `image/jpeg` frame extracted near
 * the start of a remote (federated) video so the frontend can show a thumbnail
 * instead of a black box until the first frame decodes.
 *
 * SECURITY: ffmpeg NEVER touches the network. We (1) SSRF-validate the URL and
 * every redirect hop via `assertSafePublicUrl` inside
 * `safeFetch` (BEFORE any socket is opened) with the
 * connection pinned to the validated IP — a blocked target surfaces as an
 * `SsrfRejection` and maps to 403, (2) download a bounded prefix
 * (POSTER_MAX_FETCH_BYTES) to a temp file, then (3) run ffmpeg ONLY on that local
 * file with `-protocol_whitelist file` — so even a crafted container cannot make
 * ffmpeg fetch a URL or read an arbitrary local path. On any failure (non-video,
 * no decodable frame in the prefix, ffmpeg error/timeout) we respond 404 so the
 * frontend falls back to a placeholder.
 */
router.get(
  '/poster',
  mediaPosterRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    const rawUrl = req.query.url;
    if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
      res.status(HTTP_STATUS.BAD_REQUEST).json({ error: 'Missing required "url" query parameter' });
      return;
    }

    tagMediaResponse(res, rawUrl);
    if (refuseBlockedHost(rawUrl, rawUrl, 'poster', res)) return;

    // --- Cached poster front (only when the cache is enabled) ---
    // When the cache is disabled this is COMPLETELY INERT — no FederatedMediaCache
    // lookup, no access bump — and we fall straight through to on-demand ffmpeg
    // extraction, the pre-cache behaviour. When enabled: if a cached entry for this
    // video already has a poster frame in Oxy, redirect to it instead of re-running
    // ffmpeg. Never throws — falls through to on-demand extraction on any failure.
    if (isMediaCacheEnabled() && (await tryServePosterFromCache(rawUrl, res))) {
      return;
    }

    // Absolute request deadline (fetch + decode): hard wall-clock ceiling that
    // tears the request down regardless of socket activity.
    const deadline = withRequestDeadline(res, POSTER_MAX_REQUEST_DURATION_MS, (canRespond) => {
      logger.warn('[MediaPoster] Aborting request past absolute deadline', {
        maxMs: POSTER_MAX_REQUEST_DURATION_MS,
      });
      if (canRespond) {
        res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      }
    });

    // --- Fetch the SSRF-validated upstream (redirects re-validated per hop) ---
    let upstream: SafeFetchResult;
    try {
      upstream = await safeFetch(rawUrl, mediaFetchOptions(deadline.signal));
    } catch (error) {
      if (res.headersSent || res.writableEnded) {
        return;
      }
      if (error instanceof SsrfRejection) {
        logger.warn('[MediaPoster] Rejected redirect target', { reason: error.message });
        res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'URL not permitted' });
        return;
      }
      logger.warn('[MediaPoster] Upstream fetch failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      return;
    }

    const { response } = upstream;
    deadline.setActiveResponse(response);
    if (refuseBlockedHost(rawUrl, upstream.finalUrl, 'poster', res)) {
      response.destroy();
      return;
    }
    tagMediaResponse(res, rawUrl, upstream.finalUrl);
    const upstreamStatus = response.statusCode ?? HTTP_STATUS.BAD_GATEWAY;

    // Only a 200 with a full body lets us extract a leading frame.
    if (upstreamStatus !== HTTP_STATUS.OK) {
      response.resume();
      logger.warn('[MediaPoster] Upstream returned non-OK status', { status: upstreamStatus });
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      return;
    }

    // Require an actual video content type. ffmpeg never sees this URL, but
    // rejecting non-video up front avoids buffering/decoding unrelated bytes.
    const family = contentTypeFamily(response.headers);
    if (!family.startsWith(POSTER_REQUIRED_TYPE_PREFIX)) {
      response.destroy();
      logger.warn('[MediaPoster] Upstream is not a video', { contentType: family || 'unknown' });
      res.status(HTTP_STATUS.UNSUPPORTED_MEDIA_TYPE).json({ error: 'Upstream is not a video' });
      return;
    }

    // --- Buffer a bounded prefix of the video ---
    let prefix: Buffer;
    try {
      prefix = await readBoundedPrefix(response, POSTER_MAX_FETCH_BYTES);
    } catch (error) {
      if (res.headersSent || res.writableEnded) {
        return;
      }
      logger.warn('[MediaPoster] Failed to read upstream prefix', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      return;
    }

    if (prefix.length === 0) {
      if (!res.headersSent) res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      return;
    }

    if (deadline.signal.aborted || res.destroyed || res.writableEnded) {
      deadline.abort();
      return;
    }

    // --- Extract one frame with network-sandboxed ffmpeg (local temp file) ---
    const poster = await extractPosterFrame(prefix);

    if (res.headersSent || res.writableEnded) {
      // The deadline timer already responded (or the client disconnected).
      return;
    }

    if (!poster.ok) {
      // No decodable frame in the prefix (e.g. non-faststart MP4 with moov at the
      // end), or ffmpeg failed/timed out — the frontend falls back to a placeholder.
      logger.warn('[MediaPoster] Frame extraction failed', { reason: poster.reason });
      res.status(HTTP_STATUS.NOT_FOUND).json({ error: 'Poster unavailable' });
      return;
    }

    res.setHeader('Content-Type', POSTER_CONTENT_TYPE);
    res.setHeader('Cache-Control', mediaCacheControl(res, POSTER_CACHE_CONTROL));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', MEDIA_CONTENT_DISPOSITION);
    res.setHeader('Content-Length', poster.jpeg.length);
    setPublicMediaCors(res);
    res.status(HTTP_STATUS.OK).end(poster.jpeg);
  },
);

/**
 * GET /media/gif?u=<base64url(klipy mp4 url)>&s=<hmac>
 *
 * Public, unauthenticated. Streams a not-yet-imported Klipy GIF mp4 through our
 * origin so the picker never points the client at Klipy's CDN. The route is
 * UNAUTHENTICATED on purpose — GIF tiles are rendered by the video player, which
 * sends no bearer token (exactly like the sibling `/media/proxy` and our public
 * `cloud.oxy.so` CDN URLs). The HMAC signature IS the capability: only a URL we
 * minted (from a Klipy asset we surfaced) can be fetched, so this is NOT an open
 * proxy.
 *
 * SECURITY (layered):
 *  1. `verifyGifMediaRequest` rejects any request whose signature we did not
 *     produce, and any decoded URL whose host is not Klipy-owned;
 *  2. `safeFetch` re-validates every hop with the SSRF
 *     guard (private/reserved-IP denylist) and pins the TCP connection;
 *  3. body size is capped and the request has an absolute wall-clock deadline.
 */
router.get('/gif', gifMediaRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const upstreamUrl = verifyGifMediaRequest(req.query.u, req.query.s);
  if (!upstreamUrl) {
    res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'Invalid or unsigned GIF media request' });
    return;
  }

  // Forward range/conditional headers so the player can seek and caches revalidate.
  const rangeHeader = req.headers.range;
  const extras = {
    range: typeof rangeHeader === 'string' && rangeHeader.length > 0 ? rangeHeader : undefined,
    ifNoneMatch:
      typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined,
    ifModifiedSince:
      typeof req.headers['if-modified-since'] === 'string'
        ? req.headers['if-modified-since']
        : undefined,
  };

  // Absolute request deadline (Slowloris defense): tears the request down
  // regardless of socket activity.
  const deadline = withRequestDeadline(res, MAX_REQUEST_DURATION_MS, (canRespond) => {
    logger.warn('[GifMediaProxy] Aborting request past absolute deadline', {
      maxMs: MAX_REQUEST_DURATION_MS,
    });
    if (canRespond) {
      sendUncacheableError(res, HTTP_STATUS.BAD_GATEWAY, { error: 'Upstream GIF timed out' });
    }
  });

  let upstream: SafeFetchResult;
  try {
    upstream = await safeFetch(upstreamUrl, mediaFetchOptions(deadline.signal, extras));
  } catch (error) {
    if (res.headersSent || res.writableEnded) {
      return;
    }
    if (error instanceof SsrfRejection) {
      logger.warn('[GifMediaProxy] Rejected target', { reason: error.message });
      res.status(HTTP_STATUS.FORBIDDEN).json({ error: 'URL not permitted' });
      return;
    }
    logger.warn('[GifMediaProxy] Upstream fetch failed', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream GIF unavailable' });
    return;
  }

  const { response } = upstream;
  deadline.setActiveResponse(response);
  const upstreamStatus = response.statusCode ?? HTTP_STATUS.BAD_GATEWAY;
  const statusClass = classifyUpstreamStatus(upstreamStatus);

  // 304 from a conditional request: relay validators, no body.
  if (statusClass === 'not-modified') {
    response.resume();
    relayHeader(res, 'ETag', response.headers.etag);
    relayHeader(res, 'Last-Modified', response.headers['last-modified']);
    res.setHeader('Cache-Control', mediaCacheControl(res, GIF_MEDIA_CACHE_CONTROL));
    setPublicMediaCors(res);
    res.status(HTTP_STATUS.NOT_MODIFIED).end();
    return;
  }

  // 416 Range Not Satisfiable: relay the Content-Range so the client can adjust.
  if (statusClass === 'range-not-satisfiable') {
    response.resume();
    relayHeader(res, 'Content-Range', response.headers['content-range']);
    res.status(HTTP_STATUS.RANGE_NOT_SATISFIABLE).end();
    return;
  }

  // Any non-media status (4xx/5xx/unexpected): the asset is gone or the remote
  // failed. Answer 502 (gateway problem) without leaking upstream details.
  if (statusClass !== 'media') {
    response.resume();
    logger.warn('[GifMediaProxy] Upstream returned non-media status', { status: upstreamStatus });
    res.status(HTTP_STATUS.BAD_GATEWAY).json({ error: 'Upstream GIF unavailable' });
    return;
  }

  // Reject over-large declared bodies up front (streamed bytes are also capped).
  const declaredLength = Number(response.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > GIF_MAX_CONTENT_BYTES) {
    response.destroy();
    logger.warn('[GifMediaProxy] Upstream body exceeds cap', { declaredLength });
    res.status(HTTP_STATUS.PAYLOAD_TOO_LARGE).json({ error: 'GIF too large' });
    return;
  }

  // --- Relay response headers (public, cacheable, range-aware) ---
  // We only ever sign Klipy `.mp4` variants, so force the correct type rather
  // than relaying Klipy's occasional `application/octet-stream`.
  res.setHeader('Content-Type', GIF_MEDIA_CONTENT_TYPE);
  res.setHeader('Cache-Control', mediaCacheControl(res, GIF_MEDIA_CACHE_CONTROL));
  setPublicMediaCors(res);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', MEDIA_CONTENT_DISPOSITION);
  res.setHeader('Accept-Ranges', response.headers['accept-ranges'] ?? 'bytes');
  relayHeader(res, 'Content-Length', response.headers['content-length']);
  relayHeader(res, 'Content-Range', response.headers['content-range']);
  relayHeader(res, 'ETag', response.headers.etag);
  relayHeader(res, 'Last-Modified', response.headers['last-modified']);

  res.status(
    upstreamStatus === HTTP_STATUS.PARTIAL_CONTENT ? HTTP_STATUS.PARTIAL_CONTENT : HTTP_STATUS.OK,
  );

  // --- Stream the body (never buffer whole files) ---
  response.setTimeout(UPSTREAM_SOCKET_TIMEOUT_MS, () => {
    response.destroy(new Error('upstream socket idle timeout'));
  });

  let streamedBytes = 0;
  let aborted = false;

  response.on('data', (chunk: Buffer) => {
    streamedBytes += chunk.length;
    if (streamedBytes > GIF_MAX_CONTENT_BYTES && !aborted) {
      aborted = true;
      logger.warn('[GifMediaProxy] Aborting stream past size cap', { streamedBytes });
      response.destroy();
      res.destroy();
    }
  });

  response.on('error', (error: Error) => {
    logger.warn('[GifMediaProxy] Upstream stream error', { reason: error.message });
    if (!res.headersSent) {
      sendUncacheableError(res, HTTP_STATUS.BAD_GATEWAY, { error: 'Upstream GIF unavailable' });
    } else {
      res.destroy();
    }
  });

  // If the client disconnects, tear down the upstream socket to free resources.
  res.on('close', () => {
    if (!response.destroyed) response.destroy();
  });

  response.pipe(res);
});

export default router;
