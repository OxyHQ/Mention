/**
 * People as trends: an account that many people are mentioning.
 *
 * A person is NOT a term. The term space strips `@handles` on purpose (a handle
 * is not a word anyone is talking about), clustering merges terms that co-occur,
 * and labelling, stories and the history screen all read a row's `name` as text.
 * A person therefore has its own lane: counted from `post_mentions`, scored by the
 * same pure scorer as every term, and stored as a row of `type = 'person'` whose
 * `name` is the Oxy account id. That id is the link: nothing is matched by text,
 * and what a reader sees (name, handle, avatar) is read from Oxy when the row is
 * served, never stored.
 *
 * ## Who is never shown
 *
 * Two independent gates, and an account must pass both:
 *
 * - Oxy decides who MAY be shown ({@link EligibilityReader}): a local personal
 *   account that is not a minor, not private, shows its profile and accepts
 *   mentions. Mention cannot know any of that about someone else, and is not told
 *   why an account is missing, only that it is.
 * - The person decides whether they WANT to be shown
 *   (`user_settings.privacy_show_in_trends`, on by default).
 *
 * Both fail CLOSED: when Oxy cannot be asked, nobody is shown this run.
 *
 * ## What it takes
 *
 * At least {@link TREND_PEOPLE_MIN_MENTIONERS} distinct accounts mentioning them
 * (self-mentions never count, and each mentioner is capped like an author is for a
 * term), a burst over their own trailing rate (the term scorer's, unchanged), and
 * at most {@link TREND_PEOPLE_MAX} people per batch so a list about what is
 * happening is never a list of names.
 */

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { getDb } from '../../db/postgres';
import { postMentions, posts } from '../../db/schema';
import { userSettings } from '../../db/schema/userProfile';
import { TrendingType } from '../../db/schema/discovery';
import { logger } from '../../utils/logger';
import {
  resolveTrendFirstSeenAt,
  resolveTrendStartedAt,
  scoreTrendCandidate,
  type ScoredTrend,
  type TrendCandidate,
} from './trendScoring';
import type { TrendItem } from './trendItems';

/** Distinct accounts that must have mentioned someone before they can trend. */
export const TREND_PEOPLE_MIN_MENTIONERS = 5;

/** People allowed in one batch. */
export const TREND_PEOPLE_MAX = 3;

/** Candidates sent to Oxy to ask about: the strongest, never more than its cap. */
const ELIGIBILITY_BATCH = 100;

/** One mentioned account as the aggregation measured it. */
export interface PersonCandidate {
  measurement: TrendCandidate;
  /** The account itself: a person's face is their own. */
  accountId: string;
}

/** Oxy's answer to "which of these may be shown as a trending person". */
export interface EligibilityReader {
  accountsEligibleForTrends(accountIds: readonly string[]): Promise<Set<string>>;
}

/**
 * Count, per mentioned account, how widely they were mentioned in the window.
 *
 * `windowMatch` is the SAME predicate value the term aggregation counted with
 * (public, published, original, open audience, not sensitive, not spam), so a
 * person is measured over the population a term is. Mentioner counting follows the
 * term rule: volume is capped per mentioner, so one account mentioning someone
 * twenty times contributes the cap, and the breadth floor is on distinct accounts.
 */
export async function aggregatePeople(
  windowMatch: SQL,
  recentStart: Date,
): Promise<PersonCandidate[]> {
  const { minVolume, authorPostCap } = MtnConfig.trending.detection;
  const rows = await getDb().execute<{
    person: string;
    volume: number;
    recentVolume: number;
    mentioners: number;
  }>(sql`
    with mentions as (
      select
        ${postMentions.oxyUserId} as person,
        ${posts.oxyUserId} as author,
        ${posts.createdAt} as created_at
      from ${postMentions}
      join ${posts} on ${posts.id} = ${postMentions.postId}
      where ${windowMatch}
        -- Mentioning yourself says nothing about whether others are.
        and ${posts.oxyUserId} is not null
        and ${posts.oxyUserId} <> ${postMentions.oxyUserId}
    ),
    per_author as (
      select
        person,
        author,
        count(*) as posts,
        count(*) filter (where created_at >= ${recentStart.toISOString()}::timestamptz) as recent_posts
      from mentions
      group by person, author
    )
    select
      person as "person",
      sum(least(posts, ${authorPostCap}))::int as "volume",
      sum(least(recent_posts, ${authorPostCap}))::int as "recentVolume",
      count(*)::int as "mentioners"
    from per_author
    group by person
    having sum(least(posts, ${authorPostCap})) >= ${minVolume}
      and count(*) >= ${TREND_PEOPLE_MIN_MENTIONERS}
  `);
  return rows.map((row) => ({
    accountId: row.person,
    measurement: {
      term: row.person,
      volume: row.volume,
      recentVolume: row.recentVolume,
      authorCount: row.mentioners,
      requiredAuthorCount: TREND_PEOPLE_MIN_MENTIONERS,
    },
  }));
}

/** Accounts that chose not to be shown, among `accountIds`. */
export async function loadTrendOptOuts(accountIds: readonly string[]): Promise<Set<string>> {
  if (accountIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ id: userSettings.oxyUserId })
    .from(userSettings)
    .where(
      and(
        inArray(userSettings.oxyUserId, [...accountIds]),
        eq(userSettings.privacyShowInTrends, false),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/**
 * Score the candidates and keep the people who may and want to be shown.
 *
 * Pure of storage except the opt-out read. Order matters for cost, not for the
 * answer: score first (cheap, no I/O), then ask Oxy and the settings about the few
 * that burst, then cut to the cap.
 */
export async function selectPeople(
  candidates: readonly PersonCandidate[],
  eligibility: EligibilityReader,
): Promise<ScoredTrend[]> {
  const scored = candidates
    .map((candidate) => scoreTrendCandidate(candidate.measurement))
    .filter((trend): trend is ScoredTrend => trend !== null)
    .sort((a, b) => b.score - a.score || (a.term < b.term ? -1 : 1))
    .slice(0, ELIGIBILITY_BATCH);
  if (scored.length === 0) return [];

  const ids = scored.map((trend) => trend.term);
  const [eligible, optedOut] = await Promise.all([
    eligibility.accountsEligibleForTrends(ids),
    loadTrendOptOuts(ids),
  ]);
  return scored
    .filter((trend) => eligible.has(trend.term) && !optedOut.has(trend.term))
    .slice(0, TREND_PEOPLE_MAX);
}

/**
 * The person rows of one batch, or none.
 *
 * Fail-closed on purpose: if Oxy cannot say who may be shown, no person is shown
 * this batch. A missing person costs a trend; a wrongly shown minor costs far
 * more, and the next batch is half an hour away.
 */
export async function buildPeopleTrends(
  candidates: readonly PersonCandidate[],
  calculatedAt: Date,
  eligibility: EligibilityReader,
  appearances: (ids: readonly string[]) => Promise<Map<string, Date[]>>,
): Promise<TrendItem[]> {
  let people: ScoredTrend[];
  try {
    people = await selectPeople(candidates, eligibility);
  } catch (error) {
    logger.warn('[Trending] People could not be checked this batch; showing none', { error });
    return [];
  }
  if (people.length === 0) return [];

  const seen = await appearances(people.map((person) => person.term));
  return people.map(
    (person): TrendItem => ({
      type: TrendingType.PERSON,
      name: person.term,
      terms: [person.term],
      // What a reader sees is read from Oxy when the row is served; storing a
      // name here would keep a person's name after they changed or removed it.
      displayName: '',
      category: 'other',
      description: '',
      score: person.score,
      burstScore: person.burstScore,
      volume: person.volume,
      authorCount: person.authorCount,
      momentum: person.momentum,
      startedAt: resolveTrendStartedAt(seen.get(person.term) ?? [], calculatedAt),
      firstSeenAt: resolveTrendFirstSeenAt(seen.get(person.term) ?? [], calculatedAt),
      ...(person.status ? { status: person.status } : {}),
      actorIds: [person.term],
      languages: [],
      regions: [],
      scope: 'community',
      localizedLabels: {},
    }),
  );
}

/** How long an answer about one person is trusted while serving. */
const SERVE_RECHECK_TTL_MS = 60_000;

/**
 * The most a cached response that shows a person may live, in seconds.
 *
 * The trending response is public and cached for half an hour, and an account can
 * turn private (or be found to be a minor) in Oxy at any moment with nothing
 * telling Mention. A response that names a person is therefore kept for minutes,
 * so the longest a person who stopped being eligible can still be served is this,
 * plus the {@link SERVE_RECHECK_TTL_MS} the answer was trusted for.
 */
export const PERSON_RESPONSE_TTL_SECONDS = 300;

/**
 * The second look at who may be shown, at the moment a response is built.
 *
 * The batch decided half an hour ago; serving asks again, for the few people in
 * the page, so what changed since (a private account, a switched-off setting, a
 * date of birth) is honoured on the next build rather than the next batch. An
 * answer is trusted for a minute. Fail-closed like the batch: if Oxy cannot be
 * asked, nobody is admitted, and nothing is cached.
 */
export class PeopleServingGate {
  private readonly answers = new Map<string, { admitted: boolean; at: number }>();

  constructor(
    private readonly eligibility: EligibilityReader,
    private readonly now: () => number = Date.now,
  ) {}

  async admit(accountIds: readonly string[]): Promise<Set<string>> {
    const now = this.now();
    const stale = [...new Set(accountIds)].filter((id) => {
      const known = this.answers.get(id);
      return !known || now - known.at >= SERVE_RECHECK_TTL_MS;
    });
    if (stale.length > 0) {
      try {
        const [eligible, optedOut] = await Promise.all([
          this.eligibility.accountsEligibleForTrends(stale),
          loadTrendOptOuts(stale),
        ]);
        for (const id of stale) {
          this.answers.set(id, { admitted: eligible.has(id) && !optedOut.has(id), at: now });
        }
      } catch (error) {
        logger.warn('[Trending] People could not be rechecked; showing none', { error });
        return new Set();
      }
    }
    return new Set(accountIds.filter((id) => this.answers.get(id)?.admitted === true));
  }

  /** Forget what is known about one account, e.g. because they just changed their setting. */
  forget(accountId: string): void {
    this.answers.delete(accountId);
  }
}
