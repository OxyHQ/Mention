/**
 * What a reader's own "show less like this" does to THEIR recommendations, read
 * from their standing signals on each page, so taking one back undoes it exactly:
 * nothing is written into what the app learned about them.
 *
 *  - The post they said it about leaves their recommendations, and so does a
 *    repost of it. Following, profiles, threads and links still show it.
 *  - Its author ranks lower, further after a second post of theirs; a primary
 *    topic ranks lower once they said it about several of its posts. Neither
 *    removes anything, and neither touches an account they chose: only what the
 *    app merely learned gives way to what they say (`explicitChoicePredicate`).
 *  - It fades: an old signal says nothing.
 *
 * Behind `QUALITY_FEEDBACK`: `shadow` reads and counts, `enforce` applies.
 * FAIL-OPEN: an unreadable preference is no preference. A failed read rests that
 * reader alone; reads of several different readers failing, with none answering
 * in between, rest the task's.
 */

import { topicName } from '../../../services/topics/topicNames';
import { withParentTopics } from '../../../services/moderation/contentClassification/topicHierarchy';
import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import { viewerSignalsQuery } from '../../../db/quality/qualitySignalRepository';
import { QUALITY_CONSUME_LIMITS } from '../../../services/quality/consume/limits';
import { recordSignalEffects, type SignalEffect } from '../../../services/quality/consume/metrics';
import { Backoff } from '../../../services/quality/store/writeBehind';
import { describeQueryError } from '../../../utils/describeQueryError';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import type { CandidatePost, FeedDefinition, FeedEngineContext } from '../engine/types';
import { screensRecommendations } from './policy';
import { explicitChoicePredicate, isViewerChoiceUnknown } from './viewerChoice';

export interface ViewerPreference {
  /** Whether this post leaves the reader's recommendations. */
  excludes(post: CandidatePost): boolean;
  /** The rank multiplier of this post for this reader, in (0, 1]. */
  weight(post: CandidatePost): number;
}

export const NO_PREFERENCE: ViewerPreference = { excludes: () => false, weight: () => 1 };

export interface ViewerSignal {
  postId: string | null;
  subjectOxyUserId: string | null;
  topics: readonly string[] | null;
}

// Count one vote per post. Generic News should not absorb repeated
// feedback on a subject. Prefer a child over its own parent, without
// pushing down its siblings. Explicit choices are still exempt below.
function feedbackTopic(topics?: readonly string[] | null): string | undefined {
  if (!topics?.length) return;
  const names = topics.map(topicName).filter(Boolean);
  const primary = names.find((name) => name !== 'news' && name !== 'journalism') ?? names[0];
  return (
    names.find((name) => name !== primary && withParentTopics([name])[0] === primary) ?? primary
  );
}

function tally(keys: ReadonlyArray<string | null | undefined>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

/** The preference these standing signals add up to. Pure. */
export function preferenceFrom(
  signals: readonly ViewerSignal[],
  chosen: (post: CandidatePost) => boolean,
): ViewerPreference {
  if (signals.length === 0) return NO_PREFERENCE;
  const { authorWeights, topicRepeats, topicWeight } =
    MtnConfig.feed.qualitySignals.viewerPreference;
  const said = new Set(signals.flatMap((signal) => (signal.postId ? [signal.postId] : [])));
  const authors = tally(signals.map((signal) => signal.subjectOxyUserId));
  const topics = tally(signals.map((signal) => feedbackTopic(signal.topics)));
  const repeated = new Set(
    [...topics].filter(([, count]) => count >= topicRepeats).map(([name]) => name),
  );

  return {
    excludes: (post) => said.has(post.id) || Boolean(post.boostOf && said.has(post.boostOf)),
    weight: (post) => {
      if (chosen(post)) return 1;
      const times = post.oxyUserId ? (authors.get(post.oxyUserId) ?? 0) : 0;
      let weight = times > 0 ? authorWeights[Math.min(times, authorWeights.length) - 1] : 1;
      if (repeated.size) {
        const topic = feedbackTopic(post.postClassification?.topics);
        if (topic && withParentTopics([topic]).some((name) => repeated.has(name)))
          weight *= topicWeight;
      }
      return weight;
    },
  };
}

/** `shadow`: counts each post it would remove or lower, once, and does neither. */
function measuredOnly(preference: ViewerPreference): ViewerPreference {
  const counted = new Set<string>();
  const count = (id: string, effect: SignalEffect['effect']) => {
    if (counted.has(`${effect}:${id}`)) return;
    counted.add(`${effect}:${id}`);
    recordSignalEffects('recommendation', 'shadow', [{ effect, source: 'viewer' }]);
  };
  return {
    excludes: (post) => {
      if (preference.excludes(post)) count(post.id, 'reject');
      return false;
    },
    weight: (post) => {
      if (!preference.excludes(post) && preference.weight(post) < 1) count(post.id, 'weigh');
      return 1;
    },
  };
}

const reads = new Backoff();
/** Who failed to be read since the last read that answered; no more than it takes. */
const failedReaders = new Set<string>();
const restingReaders = () =>
  new LocalTtlCache<true>({
    ttlMs: QUALITY_CONSUME_LIMITS.readerRestMs,
    maxEntries: QUALITY_CONSUME_LIMITS.maxRestingReaders,
  });
let resting = restingReaders();
/** One read per request: a session page asks again for each window it gathers. */
const byRequest = new WeakMap<FeedEngineContext, Promise<ViewerPreference>>();

/** Tests only: forget any rest of the read. */
export function resetViewerPreferenceReads(): void {
  reads.recovered();
  failedReaders.clear();
  resting = restingReaders();
}

async function read(ctx: FeedEngineContext, viewerId: string): Promise<ViewerPreference> {
  if (reads.restingForMs() > 0 || resting.get(viewerId)) return NO_PREFERENCE;
  const { maxSignals, maxAgeMs } = MtnConfig.feed.qualitySignals.viewerPreference;
  try {
    const signals = await withStatementTimeout(QUALITY_CONSUME_LIMITS.readTimeoutMs, (tx) =>
      viewerSignalsQuery(
        { actorOxyUserId: viewerId, since: new Date(Date.now() - maxAgeMs), limit: maxSignals },
        tx,
      ),
    );
    reads.recovered();
    failedReaders.clear();
    const preference = preferenceFrom(signals, explicitChoicePredicate(ctx));
    if (preference === NO_PREFERENCE) return preference;
    return config.quality.feedback === 'enforce' ? preference : measuredOnly(preference);
  } catch (error) {
    resting.set(viewerId, true);
    const { failedReadersBeforeRest } = QUALITY_CONSUME_LIMITS;
    if (failedReaders.size < failedReadersBeforeRest) failedReaders.add(viewerId);
    if (failedReaders.size >= failedReadersBeforeRest && reads.restingForMs() === 0) {
      reads.struggled();
    }
    metrics.incrementCounter('quality_evidence_unavailable_total', 1, { consumer: 'preference' });
    logger.warn('[Quality] reader preference unreadable', describeQueryError(error));
    return NO_PREFERENCE;
  }
}

/**
 * The preference that applies to this request: a signed-in reader's, on a
 * recommendation surface, with the switch on and their follows known. Never
 * rejects.
 */
export function viewerPreferenceFor(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
): Promise<ViewerPreference> {
  const viewerId = ctx.currentUserId;
  if (
    config.quality.feedback === 'off' ||
    !viewerId ||
    !screensRecommendations(definition) ||
    isViewerChoiceUnknown(ctx)
  ) {
    return Promise.resolve(NO_PREFERENCE);
  }
  let pending = byRequest.get(ctx);
  if (!pending) {
    pending = read(ctx, viewerId);
    byRequest.set(ctx, pending);
  }
  return pending;
}
