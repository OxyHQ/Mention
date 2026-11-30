/**
 * Oxy's cache holders query (`files.holders_query`): which of these
 * federation-media-cache files does Mention still hold?
 *
 * Oxy keeps Mention's media cache under the system owner
 * `__federation_media_cache__`. Those files carry no Oxy file references, so
 * Oxy's retention cannot see who uses them; it removes one only when Mention
 * says it does not hold it, and treats every id as held when Mention cannot
 * answer (non-2xx, a malformed answer, over 5 s). Mention owns cache idleness
 * itself: `federated_media_cache.last_accessed_at` and the eviction job.
 *
 * It arrives at the verified file-events endpoint (`POST /webhooks/oxy/files`),
 * as a SYNCHRONOUS request signed exactly like a file event — the same scheme
 * as `stream.key_authorization` in `@oxy.so/core/server`:
 *
 *     oxy-event-type: files.holders_query
 *     oxy-event-id: <uuid>
 *     oxy-signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 *     {"id":"<uuid>","type":"files.holders_query","occurredAt":"<iso>",
 *      "namespace":"__federation_media_cache__","fileIds":["<id>", …]}   (1–2,000 ids)
 *
 * and is answered 200 `{"held":["<id>", …]}`, the subset of `fileIds` Mention
 * holds (`db/federation/mediaCacheHolders.ts`). First-party service to service:
 * the HMAC with the files-webhook secret Oxy issued to Mention's application is
 * the whole authentication; no user, no scope, no consent.
 *
 * ## Why the verification is here and not in core
 *
 * `@oxy.so/core` 7.55.0 (Mention's pin) does not export `verifyOxySignature`.
 * TODO(oxy core): replace {@link verifyFileHoldersQuery} with core's
 * `verifyFileHoldersQuery` from `@oxy.so/core/server` once a release ships it.
 * Until then this is a line-for-line port of core's `verifyOxySignature` and
 * `parseSignatureHeader` (`packages/core/src/server/fileEvents.ts`), so the two
 * accept and refuse the same requests: `t=` digits only, every well-formed
 * `v1=` (64 hex, any case) tried, a constant-time compare, ±300 s.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** The `type` (and `oxy-event-type` header) of a holders query. */
export const FILE_HOLDERS_QUERY_EVENT_TYPE = 'files.holders_query';

/** The only namespace a holders query may ask about. */
export const FEDERATION_MEDIA_CACHE_NAMESPACE = '__federation_media_cache__';

/** Ids one query may carry. */
export const FILE_HOLDERS_QUERY_MAX_IDS = 2000;

/** Longest file id accepted (Oxy's are ObjectId hex or a uuid); bounds the lookup. */
const MAX_FILE_ID_LENGTH = 256;

/** The signature header, as in core (`FILE_EVENT_SIGNATURE_HEADER`). */
const SIGNATURE_HEADER = 'oxy-signature';

/** Replay window, as in core (`FILE_EVENT_DEFAULT_TOLERANCE_SECONDS`). */
const DEFAULT_TOLERANCE_SECONDS = 300;

/** One holders query, as Oxy sends it. */
export interface FileHoldersQuery {
  id: string;
  type: typeof FILE_HOLDERS_QUERY_EVENT_TYPE;
  occurredAt: string;
  namespace: typeof FEDERATION_MEDIA_CACHE_NAMESPACE;
  /** Distinct, in the order Oxy sent them. */
  fileIds: string[];
}

/** The answer Oxy expects: a 200 with this JSON. */
export interface FileHoldersAnswer {
  held: string[];
}

/**
 * Why a request was not accepted as a holders query, with the status to answer:
 * 401 the signature, 400 the body, 503 no secret configured yet. Oxy treats every
 * one of them as "all held".
 */
export class FileHoldersQueryVerificationError extends Error {
  readonly status: 400 | 401 | 503;

  constructor(status: 400 | 401 | 503, message: string) {
    super(message);
    this.name = 'FileHoldersQueryVerificationError';
    this.status = status;
  }
}

type HeaderBag = Record<string, string | string[] | undefined>;

function readHeader(headers: HeaderBag, name: string): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  const value =
    direct ??
    Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return Array.isArray(value) ? value[0] : value;
}

/** `t=<int>,v1=<hex>[,v1=<hex>…]`: the timestamp and every v1 signature (core's parser). */
function parseSignatureHeader(value: string): { timestamp: number; signatures: string[] } {
  let timestamp = Number.NaN;
  const signatures: string[] = [];
  for (const part of value.split(',')) {
    const [key, ...rest] = part.trim().split('=');
    const item = rest.join('=');
    if (key === 't' && /^\d+$/.test(item)) timestamp = Number(item);
    else if (key === 'v1' && /^[0-9a-f]{64}$/i.test(item)) signatures.push(item.toLowerCase());
  }
  return { timestamp, signatures };
}

/** Core's `verifyOxySignature`, throwing {@link FileHoldersQueryVerificationError}. */
function verifySignature(
  text: string,
  headers: HeaderBag,
  secret: string,
  options: { toleranceSeconds?: number; now?: Date },
): void {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new FileHoldersQueryVerificationError(503, 'No signing secret configured');
  }
  const header = readHeader(headers, SIGNATURE_HEADER);
  if (!header) throw new FileHoldersQueryVerificationError(401, 'Missing oxy-signature header');
  const { timestamp, signatures } = parseSignatureHeader(header);
  if (!Number.isFinite(timestamp) || signatures.length === 0) {
    throw new FileHoldersQueryVerificationError(401, 'Malformed oxy-signature header');
  }
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - timestamp) > tolerance) {
    throw new FileHoldersQueryVerificationError(
      401,
      'The signature timestamp is outside the replay window',
    );
  }
  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${timestamp}.${text}`).digest('hex'),
    'utf8',
  );
  const matches = signatures.some((signature) => {
    const given = Buffer.from(signature, 'utf8');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches) throw new FileHoldersQueryVerificationError(401, 'The signature does not match');
}

function malformed(message: string): FileHoldersQueryVerificationError {
  return new FileHoldersQueryVerificationError(400, message);
}

/**
 * Verify one holders query and return it. The signature is checked BEFORE the
 * body is parsed (as core does for `stream.key_authorization`), so an unsigned
 * request learns nothing about what a well-formed one looks like.
 *
 * @param rawBody - The request body EXACTLY as received.
 * @param headers - The request headers.
 * @param secret - The file-events endpoint's secret (`OXY_FILES_WEBHOOK_SECRET`).
 */
export function verifyFileHoldersQuery(
  rawBody: string | Uint8Array,
  headers: HeaderBag,
  secret: string,
  options: { toleranceSeconds?: number; now?: Date } = {},
): FileHoldersQuery {
  let text: string;
  try {
    text =
      typeof rawBody === 'string'
        ? rawBody
        : new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
  } catch {
    throw malformed('The body is not UTF-8');
  }
  verifySignature(text, headers, secret, options);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw malformed('The body is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw malformed('The body is not a holders query');
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.type !== FILE_HOLDERS_QUERY_EVENT_TYPE ||
    typeof record.id !== 'string' ||
    typeof record.occurredAt !== 'string'
  ) {
    throw malformed('The body is not a holders query');
  }
  if (record.namespace !== FEDERATION_MEDIA_CACHE_NAMESPACE) {
    throw malformed('Unsupported namespace');
  }
  const fileIds = record.fileIds;
  if (!Array.isArray(fileIds) || fileIds.length === 0) {
    throw malformed('fileIds must be a non-empty array');
  }
  if (fileIds.length > FILE_HOLDERS_QUERY_MAX_IDS) {
    throw malformed(`fileIds carries more than ${FILE_HOLDERS_QUERY_MAX_IDS} ids`);
  }
  if (
    !fileIds.every(
      (id): id is string =>
        typeof id === 'string' && id.length > 0 && id.length <= MAX_FILE_ID_LENGTH,
    )
  ) {
    throw malformed('fileIds must be non-empty strings');
  }
  return {
    id: record.id,
    type: FILE_HOLDERS_QUERY_EVENT_TYPE,
    occurredAt: record.occurredAt,
    namespace: FEDERATION_MEDIA_CACHE_NAMESPACE,
    fileIds: [...new Set(fileIds)],
  };
}
