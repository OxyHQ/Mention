/**
 * `promotion`: posts whose pot has money to spend on reach (docs/boost.md).
 *
 * It does exactly one thing: put a funded post into the candidate
 * pool of a ranked feed, with the rank multiplier its schedule calls for. After
 * that the post is an ordinary candidate. It is a DISCOVERY source (not
 * `trusted`), so it passes the discovery gate and `capDiscoveryShare` like every
 * other post that reaches someone who did not follow its author — which is also
 * what bounds how much of a page can be paid for. Payment buys candidacy and a
 * bounded lift; it buys no exemption from a filter, a block or a mute.
 *
 * The same predicates the feed uses everywhere else define who may see it:
 * public and published, not a reply, not a repost, outside content gates
 * (`discoverySafeSql`), an author whose audience is open, not an author the
 * viewer muted/blocked/hid, in the viewer's languages, not already seen. On top
 * of that, a viewer already counted for the post today is not shown it
 * again (the impression ledger is also the frequency cap).
 *
 * Fail-soft by construction: switched off, signed out, or on any error it
 * returns nothing, and the feed is exactly what it was without it.
 */

import { and, eq, exists, inArray, not } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { getDb } from '../../../../db/postgres';
import { openAudienceAuthorSql } from '../../../../db/userProfile/profileAudience';
import { assembleShellRecords } from '../../../../db/posts/postRepository';
import { listDeliverablePots, utcDay } from '../../../../db/promotions/potRepository';
import { posts } from '../../../../db/schema/posts';
import { postBoostImpressions } from '../../../../db/schema/promotions';
import {
  isAheadOfSchedule,
  promotionMultiplier,
} from '../../../../services/monetization/promotion/pacing';
import { impressionPriceFair } from '../../../../services/monetization/promotion/impressionPrice';
import { logger } from '../../../../utils/logger';
import { authorNotInSql, excludeSeenSql, notARepostSql } from '../../../../utils/feedQueryBuilder';
import { notCollapsedCrosspostSql } from '../../../../utils/feedQueryBuilder';
import { discoverySafeSql } from '../../feedSafety';
import { viewerLanguageSql } from '../../feedLanguage';
import type { CandidatePost, SourceModule } from '../types';

export const promotionSource: SourceModule = {
  id: 'promotion',
  kind: 'source',
  userComposable: false,
  gather: async (ctx, _params, cap) => {
    const config = MtnConfig.promotion;
    const viewer = ctx.currentUserId;
    const priceFair = impressionPriceFair();
    // No price, no delivery: a pot is never drained at a guessed rate.
    if (!config.enabled || !viewer || priceFair === null) return [];

    try {
      const now = new Date();
      const progressOf = (pot: { remainingFair: number; deliveredToday: number }) => ({
        remainingFair: pot.remainingFair,
        spentTodayFair: pot.deliveredToday * priceFair,
      });
      const running = (await listDeliverablePots(now, priceFair, config.maxCandidates)).filter(
        (pot) => !isAheadOfSchedule(progressOf(pot), now, config),
      );
      if (running.length === 0) return [];

      const db = getDb();
      const excludeAuthors = authorNotInSql([
        viewer,
        ...(ctx.userBehavior?.hiddenAuthors ?? []),
        ...(ctx.userBehavior?.mutedAuthors ?? []),
        ...(ctx.userBehavior?.blockedAuthors ?? []),
        ...(ctx.excludedAuthorIds ?? []),
        ...(ctx.viewerPrivacy?.blockedIds ?? []),
      ]);
      const language = viewerLanguageSql(ctx.viewerBaseLanguages);
      const seen = excludeSeenSql(ctx.seenPostIds ?? []);

      const rows = await db
        .select()
        .from(posts)
        .where(
          and(
            inArray(
              posts.id,
              running.map((pot) => pot.postId),
            ),
            eq(posts.visibility, 'public'),
            eq(posts.status, 'published'),
            eq(posts.isReply, false),
            notARepostSql(),
            notCollapsedCrosspostSql(),
            discoverySafeSql(),
            openAudienceAuthorSql(),
            excludeAuthors,
            language,
            seen,
            // Already counted for this viewer today: the ledger is the frequency cap.
            not(
              exists(
                db
                  .select({ one: postBoostImpressions.postId })
                  .from(postBoostImpressions)
                  .where(
                    and(
                      eq(postBoostImpressions.postId, posts.id),
                      eq(postBoostImpressions.viewerOxyUserId, viewer),
                      eq(postBoostImpressions.day, utcDay(now)),
                    ),
                  ),
              ),
            ),
          ),
        )
        .limit(cap);

      const byPost = new Map(running.map((pot) => [pot.postId, pot]));
      const shells: CandidatePost[] = assembleShellRecords(rows);
      return shells.flatMap((shell) => {
        const pot = byPost.get(shell.id);
        if (!pot) return [];
        shell._unassembled = true;
        shell.promotionBoost = promotionMultiplier(progressOf(pot), now, config);
        return [shell];
      });
    } catch (error) {
      logger.warn('[Feed] promotion source failed; serving the feed without it', { error });
      return [];
    }
  },
};
