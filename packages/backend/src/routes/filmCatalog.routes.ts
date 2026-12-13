/**
 * `/watch/films` (public): Mention Watch's film catalog (docs/film-catalog.md; the rules are in
 * `services/watch/filmCatalog.ts`).
 *
 *   GET /watch/films?lang=es        the browse page for the reader's country and age
 *   GET /watch/films/:slug?lang=es  a film's page, with its post's counts (`engagement`); 451 when
 *                                   the reader's country may not show it, 404 when it is not rated
 *                                   for a signed-in minor's age
 *
 * The reader's country is Cloudflare's `CF-IPCountry` and their age band Oxy's (optional auth);
 * the answers differ by both, so they are the reader's own (`private`) and never kept by a shared
 * cache.
 */

import { type Request, type Response, Router } from 'express';
import type { FilmBlockedResponse } from '@mention/shared-types';
import { isFilmSlug } from '@mention/shared-types/film';
import {
  buildCatalog,
  catalogReader,
  filmAllowedIn,
  publishedCatalog,
  publishedFilm,
  toCatalogFilmDetail,
} from '../services/watch/filmCatalog';
import { filmRatingAllowed } from '@mention/shared-types/film';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { filmEngagement } from '../services/watch/filmEngagement';
import { hydrationOptionsFor } from '../utils/hydrationOptions';
import { logger } from '../utils/logger';
import { queryString } from '../utils/queryParams';

const router = Router();

/** The reader's copy only, for a minute: the answer depends on where they are and who they are. */
const CATALOG_CACHE = 'private, max-age=60';
const CATALOG_VARY = 'CF-IPCountry, Authorization';

function language(req: Request): string | undefined {
  const lang = queryString(req.query.lang)?.trim();
  return lang && /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(lang) ? lang : undefined;
}

router.get('/', async (req: Request, res: Response) => {
  try {
    const catalog = buildCatalog(await publishedCatalog(), catalogReader(req), language(req));
    res.set('Cache-Control', CATALOG_CACHE).set('Vary', CATALOG_VARY).json(catalog);
  } catch (error) {
    logger.error('[filmCatalog] catalog read failed', { error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

router.get('/:slug', async (req: AuthRequest, res: Response) => {
  const slug = String(req.params.slug ?? '');
  if (!isFilmSlug(slug)) {
    res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const entry = await publishedFilm(slug);
    const detail = entry ? toCatalogFilmDetail(entry, language(req)) : null;
    const reader = catalogReader(req);
    // A title not rated for a minor's age is, for them, a title that is not there.
    if (!entry || !detail || !filmRatingAllowed(entry.film.ageRating, reader.ageBand)) {
      res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
      return;
    }
    res.set('Vary', CATALOG_VARY);
    if (!filmAllowedIn(entry.film.allowedCountries, reader.country)) {
      const blocked: FilmBlockedResponse = {
        error: 'unavailable_in_country',
        slug,
        title: entry.film.title,
      };
      res.set('Cache-Control', CATALOG_CACHE).status(451).json(blocked);
      return;
    }
    // The post's counts, as `GET /posts/:id` draws them for this reader.
    const engagement = await filmEngagement(entry.post, hydrationOptionsFor(req));
    res.set('Cache-Control', CATALOG_CACHE).json(engagement ? { ...detail, engagement } : detail);
  } catch (error) {
    logger.error('[filmCatalog] film read failed', { slug, error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

export default router;
