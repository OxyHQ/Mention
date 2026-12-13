import { getPdsAdminPassword } from '../../../config';
import { PDS_INTERNAL_ORIGIN } from './settings';

/**
 * XRPC calls to Mention's own PDS (docs/bluesky-native.md#the-pds). The PDS is
 * a fixed host inside the VPC, not a network peer, so these calls do not go
 * through the SSRF-safe client the connector uses for the rest of the network.
 *
 * Three kinds of authority:
 * - admin (HTTP Basic, `admin:<ATPROTO_PDS_ADMIN_PASSWORD>`): invites, handle
 *   moves, status and deletion;
 * - none: `createAccount` (with a single-use invite) and `createSession`;
 * - an account's access token: every repository write.
 */

const REQUEST_TIMEOUT_MS = 15_000;

/** A failed XRPC call, with the PDS's status and error name. */
export class PdsError extends Error {
  constructor(
    readonly nsid: string,
    readonly status: number,
    readonly error: string | undefined,
    message: string,
    /** How long the PDS asked us to wait (`Retry-After` / `RateLimit-Reset`), on a 429. */
    readonly retryAfterMs?: number,
  ) {
    super(`${nsid}: ${status} ${error ?? ''} ${message}`.trim());
    this.name = 'PdsError';
  }
}

type Auth = { kind: 'admin' } | { kind: 'bearer'; token: string } | { kind: 'none' };

function authorization(auth: Auth): Record<string, string> {
  if (auth.kind === 'none') return {};
  if (auth.kind === 'bearer') return { Authorization: `Bearer ${auth.token}` };
  const password = getPdsAdminPassword();
  if (!password) throw new Error('ATPROTO_PDS_ADMIN_PASSWORD is not configured');
  return { Authorization: `Basic ${Buffer.from(`admin:${password}`).toString('base64')}` };
}

async function call<T>(
  method: 'GET' | 'POST',
  nsid: string,
  auth: Auth,
  input: {
    params?: Record<string, string>;
    body?: unknown;
    bytes?: Buffer;
    mimeType?: string;
  } = {},
): Promise<T> {
  const url = new URL(`/xrpc/${nsid}`, PDS_INTERNAL_ORIGIN);
  for (const [key, value] of Object.entries(input.params ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = { Accept: 'application/json', ...authorization(auth) };
  let body: BodyInit | undefined;
  if (input.bytes) {
    headers['Content-Type'] = input.mimeType ?? 'application/octet-stream';
    body = new Uint8Array(input.bytes);
  } else if (input.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(input.body);
  }
  const response = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new PdsError(
      nsid,
      response.status,
      typeof json.error === 'string' ? json.error : undefined,
      typeof json.message === 'string' ? json.message : '',
      retryAfter(response.headers),
    );
  }
  return json as T;
}

/**
 * The wait a refusal asked for, in ms: `Retry-After` (seconds or an HTTP date),
 * else atproto's `RateLimit-Reset` (the epoch second the window reopens).
 */
export function retryAfter(headers: Headers, now: number = Date.now()): number | undefined {
  const value = headers.get('retry-after');
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
    const at = Date.parse(value);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  const reset = Number(headers.get('ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1_000 - now);
  return undefined;
}

/** An account's session tokens. */
export interface PdsSession {
  did: string;
  handle: string;
  accessJwt: string;
  refreshJwt: string;
}

/** A strong reference to a record version. */
export interface StrongRef {
  uri: string;
  cid: string;
}

/** A blob reference as records embed it. */
export interface BlobRef {
  $type: 'blob';
  ref: { $link: string };
  mimeType: string;
  size: number;
}

export const pdsClient = {
  /** A single-use invite code (admin). */
  async createInviteCode(): Promise<string> {
    const { code } = await call<{ code: string }>(
      'POST',
      'com.atproto.server.createInviteCode',
      { kind: 'admin' },
      { body: { useCount: 1 } },
    );
    return code;
  },

  /**
   * A new account on a new `did:plc`. `recoveryKey` (Oxy's rotation key) becomes
   * the DID's first rotation key, ahead of the PDS's own.
   */
  createAccount(input: {
    handle: string;
    email: string;
    password: string;
    inviteCode: string;
    recoveryKey: string;
  }): Promise<PdsSession> {
    return call<PdsSession>(
      'POST',
      'com.atproto.server.createAccount',
      { kind: 'none' },
      {
        body: input,
      },
    );
  },

  /** The DID of a handle the PDS holds, or null. */
  async resolveHandle(handle: string): Promise<string | null> {
    try {
      const { did } = await call<{ did: string }>(
        'GET',
        'com.atproto.identity.resolveHandle',
        { kind: 'none' },
        { params: { handle } },
      );
      return did;
    } catch (error) {
      if (error instanceof PdsError && error.status === 400) return null;
      throw error;
    }
  },

  /** Sign in with the account's derived password. */
  createSession(identifier: string, password: string): Promise<PdsSession> {
    return call<PdsSession>(
      'POST',
      'com.atproto.server.createSession',
      { kind: 'none' },
      {
        body: { identifier, password },
      },
    );
  },

  /** New tokens from a refresh token. */
  refreshSession(refreshJwt: string): Promise<PdsSession> {
    return call<PdsSession>('POST', 'com.atproto.server.refreshSession', {
      kind: 'bearer',
      token: refreshJwt,
    });
  },

  /** Whether the PDS holds an account (active or not) for `did` (admin). */
  async accountExists(did: string): Promise<boolean> {
    try {
      await call('GET', 'com.atproto.admin.getAccountInfo', { kind: 'admin' }, { params: { did } });
      return true;
    } catch (error) {
      if (error instanceof PdsError && (error.status === 400 || error.status === 404)) return false;
      throw error;
    }
  },

  /** Move an account to `handle`; the PDS verifies it and updates the DID (admin). */
  async updateAccountHandle(did: string, handle: string): Promise<void> {
    await call(
      'POST',
      'com.atproto.admin.updateAccountHandle',
      { kind: 'admin' },
      {
        body: { did, handle },
      },
    );
  },

  /** Reset an account's password (admin), for a rotated derivation root. */
  async updateAccountPassword(did: string, password: string): Promise<void> {
    await call(
      'POST',
      'com.atproto.admin.updateAccountPassword',
      { kind: 'admin' },
      {
        body: { did, password },
      },
    );
  },

  /** Deactivate or reactivate an account (admin). Bluesky hides a deactivated one. */
  async setDeactivated(did: string, deactivated: boolean): Promise<void> {
    await call(
      'POST',
      'com.atproto.admin.updateSubjectStatus',
      { kind: 'admin' },
      {
        body: {
          subject: { $type: 'com.atproto.admin.defs#repoRef', did },
          deactivated: { applied: deactivated },
        },
      },
    );
  },

  /** Delete an account, its repository and its blobs (admin). */
  async deleteAccount(did: string): Promise<void> {
    await call('POST', 'com.atproto.admin.deleteAccount', { kind: 'admin' }, { body: { did } });
  },

  /** Create or replace a record at a known key. */
  putRecord(
    token: string,
    input: {
      repo: string;
      collection: string;
      rkey: string;
      record: Record<string, unknown>;
      swapRecord?: string;
    },
  ): Promise<StrongRef> {
    return call<StrongRef>(
      'POST',
      'com.atproto.repo.putRecord',
      { kind: 'bearer', token },
      {
        body: input,
      },
    );
  },

  /** A record of a repository on this PDS, or null when there is none. */
  async getRecord(input: {
    repo: string;
    collection: string;
    rkey: string;
  }): Promise<{ uri: string; cid: string; value: Record<string, unknown> } | null> {
    try {
      return await call('GET', 'com.atproto.repo.getRecord', { kind: 'none' }, { params: input });
    } catch (error) {
      if (error instanceof PdsError && (error.status === 400 || error.status === 404)) return null;
      throw error;
    }
  },

  /** Delete a record. Deleting one that is gone is not an error. */
  async deleteRecord(
    token: string,
    input: { repo: string; collection: string; rkey: string },
  ): Promise<void> {
    await call('POST', 'com.atproto.repo.deleteRecord', { kind: 'bearer', token }, { body: input });
  },

  /** Upload bytes as a blob, referenced by a record written next. */
  async uploadBlob(token: string, bytes: Buffer, mimeType: string): Promise<BlobRef> {
    const { blob } = await call<{ blob: BlobRef }>(
      'POST',
      'com.atproto.repo.uploadBlob',
      { kind: 'bearer', token },
      { bytes, mimeType },
    );
    return blob;
  },
};
