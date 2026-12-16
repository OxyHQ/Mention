/**
 * What an account's Ethos STANDING (`./standing.ts`) allows on Mention.
 *
 * Three rules, every one INERT while Oxy's scoring is off (`scoringEnabled:
 * false`, which is also what an unreachable Oxy reads as):
 *
 *  - POSTING. An account whose true Ethos is below zero cannot create a post.
 *    Never applied to a federated post: a remote author has no Oxy Ethos.
 *  - EXTRAS. Links, direct messages to strangers and creating a community need a
 *    minimum Ethos that is a dynamic threshold (a percentile of active accounts;
 *    the formula is Oxy's and public, see `docs/ethos.md`). Posting itself is never
 *    gated by a threshold: an account at 0 can always post.
 *  - RATE. Only a negative account is held to a tighter rate
 *    (`middleware/ethosLimits.ts`).
 *
 * A refusal is an {@link EthosRestrictionError}: a 403 with a stable `code` and
 * `error.details` the app turns into an explanation (what is unavailable, what it
 * needs, when a raised threshold takes effect, where to appeal). The app reads it in
 * `packages/frontend/state/Ethos`.
 */

import { ApiError } from '../../utils/error';
import { extractUrls } from '../../utils/extractUrls';
import {
  ETHOS_FEATURES,
  getEthosStanding,
  type EthosFeature,
  type EthosStanding,
  type EthosThreshold,
} from './standing';

export const ETHOS_POSTING_RESTRICTED = 'ETHOS_POSTING_RESTRICTED';
export const ETHOS_FEATURE_LOCKED = 'ETHOS_FEATURE_LOCKED';

const FEATURE_LABELS: Record<EthosFeature, string> = {
  links: 'Links in posts',
  dmStrangers: 'Messages to people you do not know',
  createCommunity: 'Creating a community',
};

export class EthosRestrictionError extends ApiError {
  constructor(code: string, message: string, details: Record<string, unknown>) {
    super(403, message, code, details);
    this.name = 'EthosRestrictionError';
  }
}

/** Oxy's scoring is on: only then does anything below bind. */
export function ethosBinds(standing: EthosStanding): boolean {
  return standing.scoringEnabled;
}

/** The account's true balance is below zero and scoring is on. */
export function isEthosNegative(standing: EthosStanding): boolean {
  return ethosBinds(standing) && standing.balance < 0;
}

/**
 * Where to appeal, exactly as Oxy names it: the screen of the one decision that
 * closed posting (`/moderation/appeal/<statementId>`). Mention has no appeal
 * address without a decision, so when Oxy names none (a threshold, or a balance
 * with no decision behind it) there is none, and none is made up.
 */
export function appealUrlOf(standing: EthosStanding): string | null {
  return standing.appealUrl || null;
}

/**
 * Refuses a post written by, or published as, an account with a negative Ethos.
 * Takes the native authors only (the caller never passes a federated author).
 */
export async function assertMayPost(
  accountIds: ReadonlyArray<string | null | undefined>,
): Promise<void> {
  const ids = [...new Set(accountIds.filter((id): id is string => Boolean(id)))];
  const standings = await Promise.all(ids.map(getEthosStanding));
  for (const standing of standings) {
    if (!ethosBinds(standing) || standing.canPost) continue;
    const appealUrl = appealUrlOf(standing);
    throw new EthosRestrictionError(
      ETHOS_POSTING_RESTRICTED,
      appealUrl
        ? `Your Ethos is below zero, so you can't post right now. If you think this is a mistake, you can appeal: ${appealUrl}`
        : "Your Ethos is below zero, so you can't post right now.",
      appealUrl ? { appealUrl } : {},
    );
  }
}

/** What one extra needs and what is coming, for the app to explain. */
export interface FeatureNotice {
  feature: EthosFeature;
  /** `available`, `locked` (below the threshold now) or `ending` (a raised threshold will lock it on `endsAt`). */
  state: 'available' | 'locked' | 'ending';
  /** The minimum Ethos now, when Oxy said. */
  requiredEthos?: number;
  /** The raised minimum and the day it starts. */
  pending?: { value: number; effectiveAt: string };
}

export function featureNotice(standing: EthosStanding, feature: EthosFeature): FeatureNotice {
  const threshold: EthosThreshold | undefined = standing.thresholds?.[feature];
  const pending = threshold?.pending ?? undefined;
  const base = {
    feature,
    ...(threshold ? { requiredEthos: threshold.current } : {}),
  };
  if (!ethosBinds(standing)) return { ...base, state: 'available' };
  if (!standing.features[feature]) {
    return { ...base, state: 'locked', ...(pending ? { pending } : {}) };
  }
  if (pending && standing.balance < pending.value) return { ...base, state: 'ending', pending };
  return { ...base, state: 'available' };
}

export function featureNotices(standing: EthosStanding): FeatureNotice[] {
  return ETHOS_FEATURES.map((feature) => featureNotice(standing, feature));
}

/**
 * Refuses an extra the account's Ethos does not reach the threshold for.
 * `exempt` is asked only once the extra IS locked (so it costs nothing while
 * scoring is off or the account is above the threshold): it names the case the
 * threshold was never about, e.g. a message to someone who already follows you.
 */
export async function assertFeatureAllowed(
  accountId: string,
  feature: EthosFeature,
  exempt?: () => Promise<boolean>,
): Promise<void> {
  const standing = await getEthosStanding(accountId);
  if (!ethosBinds(standing) || standing.features[feature]) return;
  if (exempt && (await exempt())) return;
  const notice = featureNotice(standing, feature);
  const appealUrl = appealUrlOf(standing);
  throw new EthosRestrictionError(
    ETHOS_FEATURE_LOCKED,
    `${FEATURE_LABELS[feature]} isn't available at your account's current Ethos.`,
    {
      feature,
      ...(notice.requiredEthos !== undefined ? { requiredEthos: notice.requiredEthos } : {}),
      ...(notice.pending ? { pending: notice.pending } : {}),
      // Where a locked account disputes it, as Oxy gives it: the app offers it beside the reason.
      ...(appealUrl ? { appealUrl } : {}),
    },
  );
}

/** The text of a post that can carry a link: every author variant, or the plain text. */
type LinkBearingContent = {
  text?: string;
  variants?: ReadonlyArray<{ source?: string; text?: string }>;
  sources?: ReadonlyArray<unknown>;
};

/** Whether a post's body links anywhere: a URL in any author-written text, or a cited source. */
export function postContentHasLinks(content: LinkBearingContent): boolean {
  if (content.sources && content.sources.length > 0) return true;
  const texts = [
    content.text,
    ...(content.variants ?? []).filter((v) => v.source === 'author').map((v) => v.text),
  ];
  return texts.some((text) => typeof text === 'string' && extractUrls(text, 1).length > 0);
}

/**
 * The Ethos checks of a NATIVE post, run before anything is written. `authorIds`
 * are every account the post is written by or published as; `writerId` is the
 * person who typed it, whose standing decides whether its links are allowed.
 */
export async function assertEthosAllowsNativePost(input: {
  authorIds: ReadonlyArray<string | null | undefined>;
  writerId: string | null | undefined;
  content: LinkBearingContent;
}): Promise<void> {
  await assertMayPost(input.authorIds);
  if (input.writerId && postContentHasLinks(input.content)) {
    await assertFeatureAllowed(input.writerId, 'links');
  }
}
