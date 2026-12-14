/**
 * An account's Ethos STANDING, as Oxy serves it (`GET /ethos/:userId/standing`),
 * and the public dynamic thresholds (`GET /ethos/thresholds`). Mention computes
 * nothing: Oxy owns the balance, the tier and the thresholds; this module reads
 * them for the gates in `./gates.ts`.
 *
 * It is the one reader of those two endpoints. It is NOT `accounts/publicEthosTotal`,
 * which deliberately hides a negative total from a profile; a gate needs the TRUE
 * signed balance, so it asks the standing endpoint instead.
 *
 * FAIL OPEN, deliberately: an unreachable endpoint, a 404, a timeout or an answer
 * that does not parse is read as "allowed" (`openStanding`), never as a
 * restriction, so an Oxy outage can neither lock anybody out nor break a screen.
 * The same answer is also what an account gets while Oxy's scoring is OFF
 * (`scoringEnabled: false`): every consumer treats that as "nothing is binding".
 *
 * Cached in process (`LocalTtlCache`, short): a hot author is read once per
 * window however many posts or replies are checked, and a failed read is
 * remembered for less time so a struggling Oxy is not retried on every request.
 */

import { z } from 'zod';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { logger } from '../../utils/logger';
import { getServiceOxyClient } from '../../utils/oxyHelpers';

/** The extras whose minimum Ethos is a dynamic threshold (a percentile of active accounts). */
export const ETHOS_FEATURES = ['links', 'dmStrangers', 'createCommunity'] as const;
export type EthosFeature = (typeof ETHOS_FEATURES)[number];

const thresholdSchema = z.object({
  current: z.number(),
  pending: z.object({ value: z.number(), effectiveAt: z.string() }).nullable().optional(),
});
export type EthosThreshold = z.infer<typeof thresholdSchema>;

const featureFlagsSchema = z.object({
  links: z.boolean(),
  dmStrangers: z.boolean(),
  createCommunity: z.boolean(),
});

const standingSchema = z.object({
  userId: z.string(),
  scoringEnabled: z.boolean(),
  /** The TRUE signed total: negative is allowed. */
  balance: z.number(),
  // Descriptive only: no rule here reads it, so a tier added later never makes a standing unreadable.
  tier: z.string(),
  canPost: z.boolean(),
  features: featureFlagsSchema,
  thresholds: z
    .object({
      links: thresholdSchema,
      dmStrangers: thresholdSchema,
      createCommunity: thresholdSchema,
    })
    .optional(),
  appealUrl: z.string().nullable().optional(),
});
export type EthosStanding = z.infer<typeof standingSchema>;

const thresholdsSchema = z.object({
  /** Oxy's global switch. Absent (an older Oxy) reads as OFF. */
  scoringEnabled: z.boolean().optional(),
  computedAt: z.string().nullable().optional(),
  thresholds: z
    .object({
      links: thresholdSchema,
      dmStrangers: thresholdSchema,
      createCommunity: thresholdSchema,
    })
    .optional(),
});
export type EthosThresholds = z.infer<typeof thresholdsSchema>;

/** What an account is read as when Oxy cannot say: nothing is restricted, nothing binds. */
export function openStanding(userId: string): EthosStanding {
  return {
    userId,
    scoringEnabled: false,
    balance: 0,
    tier: 'new',
    canPost: true,
    features: { links: true, dmStrangers: true, createCommunity: true },
    appealUrl: null,
  };
}

/** One read waits this long; a slower Oxy is "allowed" for the moment. */
const READ_TIMEOUT_MS = 1500;
/** How long an answer is trusted. A newly negative account is held within this window. */
const STANDING_TTL_MS = 30_000;
/** How long a FAILED read is remembered. */
const FAILURE_TTL_MS = 15_000;
const THRESHOLDS_TTL_MS = 60_000;
const MAX_REMEMBERED_ACCOUNTS = 5_000;

const newStandings = () =>
  new LocalTtlCache<EthosStanding>({
    ttlMs: STANDING_TTL_MS,
    negativeTtlMs: FAILURE_TTL_MS,
    maxEntries: MAX_REMEMBERED_ACCOUNTS,
  });
const newThresholds = () =>
  new LocalTtlCache<EthosThresholds | null>({
    ttlMs: THRESHOLDS_TTL_MS,
    negativeTtlMs: FAILURE_TTL_MS,
    maxEntries: 1,
  });
let standings = newStandings();
let thresholds = newThresholds();

async function readOxy(url: string): Promise<unknown> {
  return getServiceOxyClient().http.request<unknown>({
    method: 'GET',
    url,
    timeout: READ_TIMEOUT_MS,
    retry: false,
    // The caches above are this module's; the SDK's would hold a stale answer longer.
    cache: false,
  });
}

/**
 * The account's standing. Never rejects: a failure answers {@link openStanding}.
 */
export async function getEthosStanding(oxyUserId: string): Promise<EthosStanding> {
  return standings.getOrLoad(
    oxyUserId,
    async () => {
      const parsed = standingSchema.safeParse(
        await readOxy(`/ethos/${encodeURIComponent(oxyUserId)}/standing`),
      );
      if (!parsed.success) throw new Error('Oxy answered a standing this service cannot read');
      return parsed.data;
    },
    (error) => {
      logger.debug('[Ethos] standing unavailable; treating the account as allowed', {
        oxyUserId,
        error: error instanceof Error ? error.message : String(error),
      });
      return openStanding(oxyUserId);
    },
  );
}

/** The public thresholds, or `null` when Oxy cannot say. Never rejects. */
export async function getEthosThresholds(): Promise<EthosThresholds | null> {
  return thresholds.getOrLoad(
    'thresholds',
    async () => {
      const parsed = thresholdsSchema.safeParse(await readOxy('/ethos/thresholds'));
      if (!parsed.success) throw new Error('Oxy answered thresholds this service cannot read');
      return parsed.data;
    },
    (error) => {
      logger.debug('[Ethos] thresholds unavailable', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    },
  );
}

/**
 * Whether Oxy's Ethos scoring is ON, for consumers that would otherwise read one
 * standing per account (a thread's authors, a feed's instances). `false` when it
 * is off, when Oxy does not say, or when it cannot be reached: those consumers
 * then do nothing, which is the inert default.
 */
export async function ethosScoringEnabled(): Promise<boolean> {
  return (await getEthosThresholds())?.scoringEnabled === true;
}

/** Tests only: forget everything read. */
export function resetEthosStandingCache(): void {
  standings = newStandings();
  thresholds = newThresholds();
}
