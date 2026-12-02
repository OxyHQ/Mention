/**
 * What the rules said about posts, kept in `post_quality` behind `QUALITY_STORE`:
 * a row for a rejected post, none for one that passes. Nobody waits for the write,
 * and a verdict already held writes nothing.
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../../config';
import {
  deleteRuleVerdicts,
  findRuleVerdicts,
  writeJunkRuleVerdicts,
  type RuleVerdictRow,
} from '../../../db/quality/postQualityRepository';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { metrics } from '../../../utils/metrics';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import type { JunkReason } from '../judge';
import { QUALITY_STORE_LIMITS } from './limits';
import { WriteBehind, type WriteResult } from './writeBehind';

const limits = QUALITY_STORE_LIMITS.postVerdicts;

/** The rules a caller applied to a post, and the first one it broke, if any. */
export interface RuleObservation {
  applied: readonly JunkReason[];
  broke: JunkReason | undefined;
}

/** What this task last recorded per post, so a popular post is looked up once an hour. */
const remembered = new LocalTtlCache<string>({
  ttlMs: limits.rememberMs,
  maxEntries: limits.rememberMax,
});

const signature = (observation: RuleObservation): string =>
  `${MtnConfig.feed.recommendationQuality.revision}:${observation.broke ?? ''}`;

/** Write what differs from what is held, `maxRows` rows at most. */
export async function writeObservations(
  observations: ReadonlyMap<string, RuleObservation>,
  maxRows: number,
): Promise<WriteResult> {
  const { revision } = MtnConfig.feed.recommendationQuality;
  const written = await withStatementTimeout(
    QUALITY_STORE_LIMITS.statementTimeoutMs,
    async (tx) => {
      const held = new Map(
        (await findRuleVerdicts([...observations.keys()], tx)).map((row) => [row.postId, row]),
      );
      const junk: RuleVerdictRow[] = [];
      const passed: string[] = [];
      for (const [postId, { applied, broke }] of observations) {
        const row = held.get(postId);
        if (broke) {
          if (row?.reason !== broke || row.revision !== revision) {
            junk.push({ postId, reason: broke, revision });
          }
        } else if (
          // A pass clears only what the caller could have found: a rule it holds
          // no evidence for stands. A verdict of older rules says nothing.
          row &&
          (row.revision !== revision || (applied as readonly string[]).includes(row.reason))
        ) {
          passed.push(postId);
        }
      }
      const storing = junk.slice(0, maxRows);
      const removing = passed.slice(0, maxRows - storing.length);
      return {
        stored: await writeJunkRuleVerdicts(storing, tx),
        removed: await deleteRuleVerdicts(removing, tx),
        unwritten: new Set([
          ...junk.slice(storing.length).map((row) => row.postId),
          ...passed.slice(removing.length),
        ]),
      };
    },
  );
  for (const [postId, observation] of observations) {
    // One left unwritten is looked at again the next time it is observed.
    if (!written.unwritten.has(postId)) remembered.set(postId, signature(observation));
  }
  metrics.incrementCounter('quality_store_writes_total', written.stored, {
    table: 'post_quality',
    op: 'upsert',
  });
  metrics.incrementCounter('quality_store_writes_total', written.removed, {
    table: 'post_quality',
    op: 'delete',
  });
  return { written: written.stored + written.removed, overBudget: written.unwritten.size };
}

export const postVerdictWriter = new WriteBehind<RuleObservation>({
  table: 'post_quality',
  maxPending: limits.maxPending,
  maxWritesPerHour: limits.maxWritesPerHour,
  write: writeObservations,
});

/** Record what the rules said, later. Nothing happens with the store `off`. */
export function observePostVerdicts(observations: ReadonlyMap<string, RuleObservation>): void {
  if (config.quality.store === 'off') return;
  for (const [postId, observation] of observations) {
    if (remembered.get(postId) !== signature(observation)) {
      postVerdictWriter.offer(postId, observation);
    }
  }
}

/** Tests only: forget these posts, and whatever is pending. */
export function resetPostVerdictStore(postIds: readonly string[]): void {
  for (const postId of postIds) remembered.delete(postId);
  postVerdictWriter.reset();
}
