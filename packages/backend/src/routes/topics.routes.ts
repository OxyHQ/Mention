import { LocalTtlCache } from '../utils/localTtlCache';
import { isTopicSlug } from '../services/moderation/contentClassification/taxonomy';
import { resolvePageLimit, resolvePageOffset } from '@oxy.so/utils/paging';
import { Router, type Request, type Response } from 'express';
import { topicSuggestions } from '../services/topics/topicSuggestions';
import { topicService } from '../services/topics/TopicService';
import { TopicType } from '@oxy.so/core';
import { queryString } from '../utils/queryParams';

const router = Router();

/** Topic listing page size (`GET /topics`). */
const DEFAULT_TOPIC_LIMIT = 20;
const MAX_TOPIC_LIMIT = 100;

/** Autocomplete page size (`GET /topics/search`). */
const DEFAULT_TOPIC_SEARCH_LIMIT = 10;
const MAX_TOPIC_SEARCH_LIMIT = 50;

function toTopicType(raw: string): TopicType | undefined {
  return Object.values(TopicType).find((topicType) => topicType === raw);
}

/**
 * GET /api/topics
 * Proxies to Oxy API for topic listing.
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    // A type the caller actually sent but that is not a TopicType is still a 400;
    // an absent (or tampered, which reads as absent) type means "no type filter".
    const rawType = queryString(req.query.type);
    const type = rawType === undefined ? undefined : toTopicType(rawType);
    const query = queryString(req.query.q);
    const locale = queryString(req.query.locale);
    const limit = resolvePageLimit(req.query.limit, {
      fallback: DEFAULT_TOPIC_LIMIT,
      max: MAX_TOPIC_LIMIT,
    });
    const offset = resolvePageOffset(req.query.offset);

    if (rawType !== undefined && type === undefined) {
      return res
        .status(400)
        .json({ error: `Invalid type. Must be one of: ${Object.values(TopicType).join(', ')}` });
    }

    const result = await topicService.list({ type, query, limit, offset, locale });
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch topics' });
  }
});

/**
 * GET /api/topics/categories
 * Returns all category-type topics. Optional locale for translations.
 */
router.get('/categories', async (req: Request, res: Response) => {
  try {
    const locale = queryString(req.query.locale);
    const categories = await topicService.getCategories(locale);
    res.json({ topics: categories });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

/**
 * GET /api/topics/search?q=...
 * Autocomplete search for topics.
 */
router.get('/search', async (req: Request, res: Response) => {
  try {
    const query = queryString(req.query.q);
    if (!query || query.trim().length === 0) {
      return res.json({ topics: [] });
    }

    const limit = resolvePageLimit(req.query.limit, {
      fallback: DEFAULT_TOPIC_SEARCH_LIMIT,
      max: MAX_TOPIC_SEARCH_LIMIT,
    });
    const topics = await topicService.search(query, limit);
    res.json({ topics });
  } catch (error) {
    res.status(500).json({ error: 'Failed to search topics' });
  }
});

// Public catalogue only. Concurrent picker requests share one call.
// Never cache a viewer, a follow relationship or an upstream failure.
const relatedCache = new LocalTtlCache<Awaited<ReturnType<typeof topicService.getRelated>>>({
  maxEntries: 256,
  ttlMs: 120000,
});

/**
 * GET /api/topics/:slug/related
 * The topics Oxy's shared catalogue has learned are related to this one, for the
 * picker that offers more once you choose one. Query: limit (max 50), locale.
 */
router.get('/:slug/related', async (req: Request, res: Response) => {
  try {
    const limit = resolvePageLimit(req.query.limit, { fallback: 20, max: 50 });
    const locale = queryString(req.query.locale);
    const slug = String(req.params.slug);
    const learned = await relatedCache
      .getOrLoad(JSON.stringify([slug, limit, locale]), () =>
        topicService.getRelated(slug, limit, locale),
      )
      .catch((error) => {
        if (!isTopicSlug(slug)) throw error;
        res.set('Cache-Control', 'no-store');
        return [];
      });
    res.json({ related: topicSuggestions(slug, learned, limit, locale) });
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status === 404) {
      return res.status(404).json({ error: 'Topic not found' });
    }
    res.status(500).json({ error: 'Failed to fetch related topics' });
  }
});

/**
 * GET /api/topics/:slug
 * Get a single topic by slug.
 */
router.get('/:slug', async (req: Request, res: Response) => {
  try {
    const slug = String(req.params.slug);
    const topic = await topicService.getBySlug(slug);
    if (!topic) {
      return res.status(404).json({ error: 'Topic not found' });
    }
    res.json(topic);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch topic' });
  }
});

export default router;
