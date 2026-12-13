/**
 * `/watch/films` (public): Mention Watch's film catalog (docs/film-catalog.md; the rules are in
 * `services/watch/filmCatalog.ts`).
 *
 *   GET /watch/films?lang=es        the browse page for the reader's country
 *   GET /watch/films/:slug?lang=es  a film's page; 451 when the reader's country may not show it
 *
 * The reader's country is Cloudflare's `CF-IPCountry`; the answers differ by country, so they are
 * the reader's own (`private`) and never kept by a shared cache.
 */

import { type Request, type Response, Router } from 'express';
import type { FilmBlockedResponse } from '@mention/shared-types';
import { isFilmSlug } from '@mention/shared-types/film';
import { readerCountry } from '../utils/readerCountry';
import {
  buildCatalog,
  filmAllowedIn,
  publishedCatalog,
  publishedFilm,
  toCatalogFilmDetail,
} from '../services/watch/filmCatalog';
import { logger } from '../utils/logger';
import { queryString } from '../utils/queryParams';

const router = Router();

/** The reader's copy only, for a minute: the answer depends on where they are. */
const CATALOG_CACHE = 'private, max-age=60';

function language(req: Request): string | undefined {
  const lang = queryString(req.query.lang)?.trim();
  return lang && /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(lang) ? lang : undefined;
}

router.get('/', async (req: Request, res: Response) => {
  try {
    const catalog = buildCatalog(
      await publishedCatalog(),
      readerCountry(req.headers['cf-ipcountry']),
      language(req),
    );
    res.set('Cache-Control', CATALOG_CACHE).set('Vary', 'CF-IPCountry').json(catalog);
  } catch (error) {
    logger.error('[filmCatalog] catalog read failed', { error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

router.get('/:slug', async (req: Request, res: Response) => {
  const slug = String(req.params.slug ?? '');
  if (!isFilmSlug(slug)) {
    res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
    return;
  }
  try {
    const entry = await publishedFilm(slug);
    const detail = entry ? toCatalogFilmDetail(entry, language(req)) : null;
    if (!entry || !detail) {
      res.set('Cache-Control', 'no-store').status(404).json({ error: 'Not found' });
      return;
    }
    res.set('Vary', 'CF-IPCountry');
    if (!filmAllowedIn(entry.film.allowedCountries, readerCountry(req.headers['cf-ipcountry']))) {
      const blocked: FilmBlockedResponse = {
        error: 'unavailable_in_country',
        slug,
        title: entry.film.title,
      };
      res.set('Cache-Control', CATALOG_CACHE).status(451).json(blocked);
      return;
    }
    res.set('Cache-Control', CATALOG_CACHE).json(detail);
  } catch (error) {
    logger.error('[filmCatalog] film read failed', { slug, error });
    res.set('Cache-Control', 'no-store').status(503).json({ error: 'Catalog unavailable' });
  }
});

export default router;
