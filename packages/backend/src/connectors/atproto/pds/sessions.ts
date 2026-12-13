import { getRedisClient } from '../../../utils/redis';
import { withRedisFallback } from '../../../utils/redisHelpers';
import { pdsAccountPassword } from './accountPassword';
import { PdsError, pdsClient } from './pdsClient';

/**
 * An account's access token for repository writes, cached in Redis. The PDS
 * limits sign-ins per account (30 in 5 minutes, 300 a day), so a token is reused
 * until shortly before it expires (two hours) instead of signing in per write.
 * Without Redis every write signs in, which those limits still allow for one
 * person's activity.
 */

const KEY_PREFIX = 'atproto:pds-session:v1:';
const TOKEN_TTL_SECONDS = 90 * 60;

function keyFor(did: string): string {
  return `${KEY_PREFIX}${did}`;
}

async function signIn(did: string, oxyUserId: string): Promise<string> {
  const password = pdsAccountPassword(oxyUserId);
  let session: Awaited<ReturnType<typeof pdsClient.createSession>>;
  try {
    session = await pdsClient.createSession(did, password);
  } catch (error) {
    // A rotated derivation root: put the password back to what it derives now.
    if (!(error instanceof PdsError) || error.status !== 401) throw error;
    await pdsClient.updateAccountPassword(did, password);
    session = await pdsClient.createSession(did, password);
  }
  const redis = getRedisClient();
  await withRedisFallback(
    redis,
    async () => {
      await redis.setEx(keyFor(did), TOKEN_TTL_SECONDS, session.accessJwt);
    },
    undefined,
    'atprotoSessionSet',
  );
  return session.accessJwt;
}

/** A valid access token for the account. */
export async function accessToken(did: string, oxyUserId: string): Promise<string> {
  const redis = getRedisClient();
  const cached = await withRedisFallback(
    redis,
    async () => redis.get(keyFor(did)),
    null,
    'atprotoSessionGet',
  );
  return cached ?? signIn(did, oxyUserId);
}

/**
 * Run `write` with the account's token, signing in again once when the PDS
 * refuses a cached token (expired, or the account was reset).
 */
export async function withAccessToken<T>(
  did: string,
  oxyUserId: string,
  write: (token: string) => Promise<T>,
): Promise<T> {
  try {
    return await write(await accessToken(did, oxyUserId));
  } catch (error) {
    if (!(error instanceof PdsError) || error.status !== 401) throw error;
    return write(await signIn(did, oxyUserId));
  }
}

/** Forget the account's cached token (deactivation, deletion). */
export async function forgetAccessToken(did: string): Promise<void> {
  const redis = getRedisClient();
  await withRedisFallback(
    redis,
    async () => {
      await redis.del(keyFor(did));
    },
    undefined,
    'atprotoSessionDel',
  );
}
