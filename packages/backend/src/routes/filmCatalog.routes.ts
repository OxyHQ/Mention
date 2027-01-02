/**
 * `/watch/films` (public): Mention Watch's film catalog (docs/film-catalog.md; the rules are in
 * `services/watch/filmCatalog.ts`).
 *
 *   GET /watch/films?lang=es&langs=es,en  the browse page for the reader's country and age,
 *                                   listing the titles they can follow in one of their languages
 *   GET /watch/films/:id?lang=es    a film's page, with its post's counts (`engagement`); 451 when
 *                                   the reader's country may not show it, 404 when it is not rated
 *                                   for a signed-in minor's age. `:id` is the film's id (its
 *                                   `/watch/<id>` address); its slug answers too, for the links
 *                                   and apps that name it
 *   POST /watch/films/:id/artwork-events  counts a card opened or the film played, by the backdrop
 *                                   variant the reader was shown (no reader is named)
 *   GET /search/films?q=…&lang=es&langs=es,en  the films that match what was typed, for the same
 *                                   reader (`filmSearchRoutes`)
 *
 * The reader's country is Cloudflare's `CF-IPCountry` and their age band Oxy's (optional auth; 503
 * when a signed-in reader's cannot be read);
 * the answers differ by both, so they are the reader's own (`private`) and never kept by a shared
 * cache. `lang` is the language the page is written in (synopsis, title logo); browse and search
 * list only the titles the reader can follow ({@link audioLanguages}), a film's page every title.
 */

import { type Request, type Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import type { FilmBlockedResponse } from '@mention/shared-types';
import { isFilmId, isFilmSlug } from '@mention/shared-types/film';
import { RedisStore } from '../middleware/rateLimitStore';
import { hashedIpKey } from '../utils/ipKey';
import {
  artworkEventOf,
  buildCatalog,
  catalogReader,
  knownCatalogReader,
  publishedCatalog,
  publishedFilm,
  recordFilmArtworkEvent,
  searchCatalog,
  toCatalogFilmDetail,
  type KnownCatalogReader,
} from '../services/watch/filmCatalog';
import { filmRatingAllowed } from '@mention/shared-types/film';
import { filmAllowedIn } from '../services/watch/filmAvailability';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { filmEngagement } from '../services/watch/filmEngagement';
import { hydrationOptionsFor } from '../utils/hydrationOptions';
import { createScopedOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import {
  languageLadder,
  loadViewerLanguages,
  requestLanguageCandidates,
  requestLanguageList,
} from '../utils/viewerLanguage';
import { queryString } from '../utils/queryParams';

const router = Router();

/** The reader's copy only, for a minute: the answer depends on where they are and who they are. */
const CATALOG_CACHE = 'private, max-age=60';
const CATALOG_VARY = 'CF-IPCountry, Authorization';
/** Browse and search also follow `Accept-Language` when the app names no languages. */
const LISTING_VARY = `${CATALOG_VARY}, Accept-Language`;

function language(req: Request): string | undefined {
  const lang = queryString(req.query.lang)?.trim();
  return lang && /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(lang) ? lang : undefined;
}

/**
 * The languages a browse or search lists titles for, most preferred first: the ones the app names
 * (`?langs=`, the reader's own list), else `?lang`, the signed-in reader's Oxy account languages
 * and `Accept-Language` ({@link languageLadder}).
 */
async function audioLanguages(req: AuthRequest): Promise<string[]> {
  const listed = requestLanguageList(req);
  if (listed.length) return listed;
  const account = req.user?.id
    ? await loadViewerLanguages(req.user.id, createScopedOxyClient(req))
    : [];
  return languageLadder(requestLanguageCandidates(req), account);
}

/** The reader of a browse or search: who they are, and the languages they can follow. */
async function listingReader(req: AuthRequest): Promise<KnownCatalogReader> {
  const [reader, languages] = await Promise.all([
    knownCatalogReader(catalogReader(req)),
    audioLanguages(req),
  ]);
  return { ...reader, audioLanguages: languages };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const catalog = buildCatalog(await publishedCatalog(), await listingReader(req), language(req));
    res.set('Cache-Control', CATALOG_CACHE).set('Vary', LISTING_VARY).json(catalog);
  } catch (error) {
    logger.error('[filmCatalog] catalog read failed', { error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

/** A film named by its id or by its slug (`publishedFilm` takes either). */
const isFilmKey = (key: string): boolean => isFilmId(key) || isFilmSlug(key);

router.get('/:key', async (req: AuthRequest, res: Response) => {
  const key = String(req.params.key ?? '');
  if (!isFilmKey(key)) {
    res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const entry = await publishedFilm(key);
    const detail = entry ? toCatalogFilmDetail(entry, language(req)) : null;
    // Its audio languages never close a film's page: a shared link opens for every reader.
    const reader = await knownCatalogReader(catalogReader(req));
    // A title not rated for a minor's age is, for them, a title that is not there.
    if (!entry || !detail || !filmRatingAllowed(entry.film.ageRating, reader.ageBand)) {
      res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
      return;
    }
    res.set('Vary', CATALOG_VARY);
    if (!filmAllowedIn(entry.film.allowedCountries, reader.country)) {
      const blocked: FilmBlockedResponse = {
        error: 'unavailable_in_country',
        slug: entry.film.slug,
        title: entry.film.title,
      };
      res.set('Cache-Control', CATALOG_CACHE).status(451).json(blocked);
      return;
    }
    // The post's counts, as `GET /posts/:id` draws them for this reader.
    const engagement = await filmEngagement(entry.post, hydrationOptionsFor(req));
    res.set('Cache-Control', CATALOG_CACHE).json(engagement ? { ...detail, engagement } : detail);
  } catch (error) {
    logger.error('[filmCatalog] film read failed', { key, error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

/**
 * A reader opens a few cards and plays a film now and then: 30 a minute per address is far above
 * that and a short leash for a loop.
 */
const artworkEventsRateLimiter = rateLimit({
  store: new RedisStore({ prefix: 'rate-limit:film-artwork-events:', windowMs: 60 * 1000 }),
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req: Request) => hashedIpKey(req),
  message: 'Too many events. Please slow down.',
  standardHeaders: true,
  legacyHeaders: false,
});

router.post(
  '/:key/artwork-events',
  artworkEventsRateLimiter,
  async (req: Request, res: Response) => {
    const key = String(req.params.key ?? '');
    const event = artworkEventOf(req.body);
    res.set('Cache-Control', 'no-store');
    if (!isFilmKey(key) || !event) {
      res.status(400).json({ error: 'Invalid event' });
      return;
    }
    try {
      const counted = await recordFilmArtworkEvent(key, event);
      if (!counted) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.status(204).end();
    } catch (error) {
      logger.error('[filmCatalog] artwork event failed', { key, error });
      res.status(503).json({ error: 'Unavailable' });
    }
  },
);

/** The longest search a reader types, in characters. */
const FILM_SEARCH_MAX_LENGTH = 200;

/** `/search/films`: the catalog's films that match `q`, for the reader's country and age, in their language. */
export const filmSearchRoutes = Router();

filmSearchRoutes.get('/', async (req: AuthRequest, res: Response) => {
  const query = (queryString(req.query.q) ?? '').trim().slice(0, FILM_SEARCH_MAX_LENGTH);
  try {
    const found = searchCatalog(
      await publishedCatalog(),
      query,
      await listingReader(req),
      language(req),
    );
    res.set('Cache-Control', CATALOG_CACHE).set('Vary', LISTING_VARY).json(found);
  } catch (error) {
    logger.error('[filmCatalog] film search failed', { error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

export default router;
