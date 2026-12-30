import { normalizeAudienceLanguages } from '@mention/shared-types';
import { filmAudioLanguages, publishedFilm } from '../watch/filmCatalog';

/**
 * What a post write asked for, as the request named it: `audienceLanguages`
 * (language tags) or `filmSlug` (a published Mention Watch film, whose audio
 * languages become the audience).
 */
export interface PostAudienceRequest {
  audienceLanguages?: unknown;
  filmSlug?: unknown;
}

/**
 * The result of {@link resolvePostAudience}:
 *  - `audienceLanguages: undefined` — the request named no audience (a create
 *    stores none; an update leaves the stored one as it is);
 *  - `audienceLanguages: null` — clear it (an update only);
 *  - a list — store it, already normalized.
 */
export type PostAudienceResolution =
  | { ok: true; audienceLanguages: string[] | null | undefined }
  | { ok: false; status: 400 | 404; message: string };

const MAX_FILM_SLUG_LENGTH = 200;

/**
 * Validate the audience a post write asks for, and derive it from a film.
 *
 * - Both fields at once is a 400: they are two ways of saying the same thing.
 * - `audienceLanguages` must be a non-empty list of valid tags on a create; each
 *   is reduced to its base subtag (`es-ES` → `es`, `zxx`/`und` kept), deduped.
 *   On an update `null` or `[]` clears it.
 * - `filmSlug` names a PUBLISHED film (404 otherwise); the audience is its
 *   spoken and dubbed languages (`filmAudioLanguages`: `zxx` for a film with no
 *   dialogue). A film that declares none is a 400 rather than a post nobody is
 *   shown or everybody is.
 */
export async function resolvePostAudience(
  request: PostAudienceRequest,
  mode: 'create' | 'update',
): Promise<PostAudienceResolution> {
  const { audienceLanguages, filmSlug } = request;
  const hasLanguages = audienceLanguages !== undefined;
  const hasFilm = filmSlug !== undefined && filmSlug !== null;
  if (hasLanguages && hasFilm) {
    return {
      ok: false,
      status: 400,
      message: 'Send audienceLanguages or filmSlug, not both',
    };
  }
  if (hasFilm) {
    if (
      typeof filmSlug !== 'string' ||
      !filmSlug.trim() ||
      filmSlug.length > MAX_FILM_SLUG_LENGTH
    ) {
      return { ok: false, status: 400, message: 'filmSlug must be a film slug' };
    }
    const entry = await publishedFilm(filmSlug.trim().toLowerCase());
    if (!entry) return { ok: false, status: 404, message: 'Film not found' };
    const languages = filmAudioLanguages(entry.film);
    if (languages.length === 0) {
      return { ok: false, status: 400, message: 'This film declares no audio languages' };
    }
    return { ok: true, audienceLanguages: languages };
  }
  if (!hasLanguages) return { ok: true, audienceLanguages: undefined };
  if (mode === 'update' && (audienceLanguages === null || isEmptyList(audienceLanguages))) {
    return { ok: true, audienceLanguages: null };
  }
  if (audienceLanguages === null) return { ok: true, audienceLanguages: undefined };
  const normalized = normalizeAudienceLanguages(audienceLanguages);
  if (!normalized.ok) return { ok: false, status: 400, message: normalized.error };
  return { ok: true, audienceLanguages: normalized.languages };
}

function isEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}
