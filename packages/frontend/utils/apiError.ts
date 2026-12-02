import { isRecord } from '@/utils/isRecord';

/**
 * An HTTP client error carrying a `response`: axios's `AxiosError`, or the
 * public client's `PublicHttpError` (`utils/publicHttp`) shaped like it. The
 * same test as axios's own `isAxiosError`, without importing axios.
 */
interface HttpClientError {
  isAxiosError: true;
  code?: string;
  message?: string;
  response?: { status?: number; data?: unknown };
}

function isAxiosError(value: unknown): value is HttpClientError {
  return isRecord(value) && value.isAxiosError === true;
}

/**
 * Normalized, transport-agnostic view of a caught error.
 *
 * Extracted once from an `unknown` value so services, hooks, and screens don't
 * each re-implement the (error-prone) narrowing of axios / `Error` / serialized
 * shapes. Every field is optional because the source may be anything that was
 * `throw`n — including non-`Error` values.
 */
export interface NormalizedApiError {
  /** HTTP status code, when the failure came back from the server. */
  status?: number;
  /**
   * Stable machine-readable code. Either the backend's `code`/`error` field or,
   * for transport-level failures, a synthetic code (e.g. `NETWORK`, `TIMEOUT`).
   */
  code?: string;
  /** Best human-readable message available (server message preferred). */
  message: string;
}

/** Shape we defensively read off a JSON error body returned by the backend. */
interface ServerErrorBody {
  message?: unknown;
  error?: unknown;
  code?: unknown;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Walk a value to find a thrown error's `cause` chain produced via
 * `new Error(msg, { cause })`. Returns the first link (depth-1) so callers can
 * inspect the underlying transport error that a service preserved.
 */
function unwrapCause(error: unknown): unknown {
  if (error instanceof Error && 'cause' in error && error.cause !== undefined) {
    return error.cause;
  }
  if (isRecord(error) && 'cause' in error && error.cause !== undefined) {
    return error.cause;
  }
  return undefined;
}

/**
 * Extract a typed `{ status, code, message }` from any caught value.
 *
 * Input is `unknown` and narrowed with type guards — never `any`. The original
 * error and its `cause` (when a service rethrew with `new Error(msg, { cause })`)
 * are both inspected so context preserved upstream is recovered here.
 */
export function normalizeApiError(error: unknown): NormalizedApiError {
  // Prefer the underlying transport error when one was preserved as `cause`.
  // A service may have rethrown `new Error('Failed to ...', { cause: axiosErr })`,
  // in which case the status/code live on the cause, not the wrapper.
  const cause = unwrapCause(error);

  for (const candidate of [error, cause]) {
    if (candidate === undefined) continue;

    if (isAxiosError(candidate)) {
      const status = candidate.response?.status;
      const body = candidate.response?.data;
      const nestedError = isRecord(body) && isRecord(body.error) ? body.error : undefined;
      const serverMessage =
        readString(nestedError?.message) ??
        (isRecord(body)
          ? (readString((body as ServerErrorBody).message) ??
            readString((body as ServerErrorBody).error))
          : undefined);
      const serverCode =
        readString(nestedError?.code) ??
        (isRecord(body) ? readString((body as ServerErrorBody).code) : undefined);

      let code = serverCode;
      if (!code) {
        if (candidate.code === 'ECONNABORTED' || candidate.code === 'ETIMEDOUT') {
          code = 'TIMEOUT';
        } else if (status === undefined) {
          // No response at all → request never reached the server.
          code = 'NETWORK';
        }
      }

      const message =
        serverMessage ??
        candidate.message ??
        (status !== undefined ? `Request failed with status ${status}` : 'Network request failed');

      return { status, code, message };
    }
  }

  // Non-axios path: a service may have rethrown a plain Error and stamped a
  // numeric `status`/string `code` onto it — and `@oxy.so/core` throws exactly
  // that shape (`handleHttpError` → `{ message, code, status }`, with status 0
  // for a failure that never reached the server).
  //
  // Prefer the candidate that carries a STATUS. A service that rethrew
  // `new Error(msg, { cause })` leaves the status on the CAUSE while the wrapper
  // carries only a message, so returning the first message-bearing candidate
  // reported a 500 as statusless — which a retry/offline classifier then reads
  // as "the device has no connection". The axios branch above already lets the
  // cause win for the same reason.
  let statusless: NormalizedApiError | undefined;
  for (const candidate of [error, cause]) {
    if (!isRecord(candidate)) continue;
    const status = typeof candidate.status === 'number' ? candidate.status : undefined;
    const code = readString(candidate.code);
    const message = readString(candidate.message);
    if (status === undefined && code === undefined && message === undefined) continue;
    const normalized: NormalizedApiError = { status, code, message: message ?? 'Unexpected error' };
    if (status !== undefined) return normalized;
    statusless ??= normalized;
  }
  if (statusless) return statusless;

  if (error instanceof Error) {
    return { message: error.message };
  }

  return { message: typeof error === 'string' && error.length > 0 ? error : 'Unexpected error' };
}

/** `true` when the failure is a client/network connectivity problem, not a server response. */
export function isNetworkError(error: NormalizedApiError): boolean {
  return error.status === undefined && (error.code === 'NETWORK' || error.code === 'TIMEOUT');
}

/** `true` when the server rejected the request as rate limited. */
export function isRateLimitError(error: NormalizedApiError): boolean {
  return error.status === 429 || error.code === 'RATE_LIMITED';
}

/**
 * `true` when the request was rejected as invalid input (bad request /
 * unprocessable entity), e.g. a post that is too long or otherwise malformed.
 */
export function isValidationError(error: NormalizedApiError): boolean {
  return error.status === 400 || error.status === 422 || error.code === 'VALIDATION';
}

/**
 * Stable, transport-agnostic classification of a failed mutation, suitable for
 * mapping to a localized user-facing message. Shared so screens and hooks
 * classify identically.
 */
export type ApiErrorReason = 'validation' | 'rateLimited' | 'network' | 'server';

/** Classify a caught error into a {@link ApiErrorReason} for user messaging. */
export function classifyApiError(error: unknown): {
  reason: ApiErrorReason;
  normalized: NormalizedApiError;
} {
  const normalized = normalizeApiError(error);
  let reason: ApiErrorReason = 'server';
  if (isRateLimitError(normalized)) {
    reason = 'rateLimited';
  } else if (isValidationError(normalized)) {
    reason = 'validation';
  } else if (isNetworkError(normalized)) {
    reason = 'network';
  }
  return { reason, normalized };
}

/**
 * Pull a human-readable message off an axios-style error's response body,
 * falling back to `fallback` when the value isn't a response-bearing error or
 * carries no server-provided `error`/`message`. Unlike {@link normalizeApiError},
 * this deliberately never surfaces a raw `Error.message` — a non-response error
 * (plain `Error`, network failure, thrown string) yields `fallback` — so it is
 * safe to show directly in mutation UI without leaking transport internals.
 */
/** The request was refused for want of a session (401). */
export function isUnauthorizedError(error: unknown): boolean {
  return normalizeApiError(error).status === 401;
}

/** The server answered that the thing asked for does not exist (404). */
export function isNotFoundError(error: unknown): boolean {
  return normalizeApiError(error).status === 404;
}

export function getErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'response' in error) {
    const response = (error as { response?: { data?: { error?: string; message?: string } } })
      .response;
    return response?.data?.error || response?.data?.message || fallback;
  }
  return fallback;
}
