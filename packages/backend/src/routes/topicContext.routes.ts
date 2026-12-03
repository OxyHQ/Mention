import { TOPIC_CONTEXT_SURFACES, type TopicContextSurface } from '@mention/shared-types';
import { Router } from 'express';
import { config } from '../config';
import { cacheControl } from '../middleware/cacheControl';
import { feedIPRateLimiter } from '../middleware/security';
import { reportsReader } from '../services/topicContext/reliefWebReports';
import { topicContext } from '../services/topicContext/topicContext';
import { queryString } from '../utils/queryParams';

/**
 * Topic context notices.
 *
 * PUBLIC ROUTES - No authentication required. Every answer is empty or 404 while
 * `TOPIC_CONTEXT_ENABLED` is off or the topic's own `enabled` is, and nothing
 * here reads or changes a post.
 *
 * Cached briefly at the edge: short enough that switching a topic off is seen
 * within minutes, long enough that a busy search page costs one origin read.
 */
const cacheShort = cacheControl('public, max-age=60, s-maxage=120');

const MAX_QUERY_LENGTH = 200;
const MAX_HASHTAG_LENGTH = 80;
const MAX_LOCALE_LENGTH = 35;

const isSurface = (value: string | undefined): value is TopicContextSurface =>
  (TOPIC_CONTEXT_SURFACES as readonly (string | undefined)[]).includes(value);

interface TopicContextRouterDeps {
  context?: Pick<typeof topicContext, 'match' | 'statDetail' | 'findStat'>;
  reports?: Pick<typeof reportsReader, 'read'>;
}

export function createTopicContextRouter({
  context = topicContext,
  reports = reportsReader,
}: TopicContextRouterDeps = {}): Router {
  const router = Router();
  if (config.runtime.isProduction) router.use(feedIPRateLimiter);

  /**
   * GET /api/topic-context?surface=<search|hashtag|trend|feed>&query=&hashtag=&locale=
   *
   * The enabled topics that apply to the search text, hashtag, trend or feed being
   * opened, in the reader's language. `{ topics: [] }` when none do.
   */
  router.get('/', cacheShort, async (req, res) => {
    const surface = queryString(req.query.surface);
    const query = queryString(req.query.query)?.trim();
    const hashtag = queryString(req.query.hashtag)?.trim();
    const locale = queryString(req.query.locale)?.trim();

    if (!isSurface(surface)) {
      res
        .status(400)
        .json({ error: `surface must be one of: ${TOPIC_CONTEXT_SURFACES.join(', ')}` });
      return;
    }
    if (
      (query && query.length > MAX_QUERY_LENGTH) ||
      (hashtag && hashtag.length > MAX_HASHTAG_LENGTH) ||
      (locale && locale.length > MAX_LOCALE_LENGTH)
    ) {
      res.status(400).json({ error: 'query, hashtag or locale is too long' });
      return;
    }

    res.json({ topics: await context.match({ surface, query, hashtag, locale }) });
  });

  /** GET /api/topic-context/:topicId/stats/:statId?locale= — the header of a stat's screen. */
  router.get('/:topicId/stats/:statId', cacheShort, async (req, res) => {
    const locale = queryString(req.query.locale)?.trim().slice(0, MAX_LOCALE_LENGTH);
    const detail = await context.statDetail(
      String(req.params.topicId),
      String(req.params.statId),
      locale,
    );
    if (!detail) {
      res.status(404).json({ error: 'No such topic stat' });
      return;
    }
    res.json(detail);
  });

  /** GET /api/topic-context/:topicId/stats/:statId/reports — title, date and link of each ReliefWeb item. */
  router.get('/:topicId/stats/:statId/reports', cacheShort, async (req, res) => {
    const found = context.findStat(String(req.params.topicId), String(req.params.statId));
    if (!found) {
      res.status(404).json({ error: 'No such topic stat' });
      return;
    }
    res.json({ reports: await reports.read(found.stat.reports) });
  });

  return router;
}

export default createTopicContextRouter();
