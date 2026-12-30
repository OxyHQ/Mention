import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Post audience languages without a database: the in-memory twins of the SQL
 * predicates (`feedLanguage.ts`), the write-side validation and film derivation
 * (`resolvePostAudience`), and how a request's `?langs=` reaches the reader's
 * languages (`requestLanguageCandidates`, `resolveViewerBaseLanguages`).
 */

const film = vi.hoisted(() => ({
  entry: null as null | {
    film: { spokenAudioLanguages: string[] | null; audioTracks: Array<{ language: string }> };
  },
}));
vi.mock('../services/watch/filmCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/watch/filmCatalog')>()),
  publishedFilm: vi.fn(async () => film.entry),
}));

import {
  audienceAdmits,
  languageKeysAdmit,
  postAudienceAdmits,
  readableInViewerLanguages,
  readableLanguageKeys,
} from '../mtn/feed/feedLanguage';
import { resolvePostAudience } from '../services/posts/postAudienceLanguages';
import { requestLanguageCandidates } from '../utils/viewerLanguage';
import { resolveViewerBaseLanguages } from '../mtn/feed/feedContext';

beforeEach(() => {
  film.entry = null;
});

describe('the audience predicate in memory', () => {
  it('admits untargeted posts, unknown readers, zxx/und and overlaps only', () => {
    expect(audienceAdmits(null, ['en'])).toBe(true);
    expect(audienceAdmits(['es'], undefined)).toBe(true);
    expect(audienceAdmits(['es'], [])).toBe(true);
    expect(audienceAdmits(['zxx'], ['en'])).toBe(true);
    expect(audienceAdmits(['und', 'es'], ['en'])).toBe(true);
    expect(audienceAdmits(['es', 'fr'], ['fr'])).toBe(true);
    expect(audienceAdmits(['es'], ['en'])).toBe(false);
  });

  it('always admits the author', () => {
    const post = { audienceLanguages: ['es'], oxyUserId: 'author' };
    expect(postAudienceAdmits(post, { viewerBaseLanguages: ['en'], currentUserId: 'author' })).toBe(
      true,
    );
    expect(postAudienceAdmits(post, { viewerBaseLanguages: ['en'], currentUserId: 'other' })).toBe(
      false,
    );
  });

  it('never lets a machine translation bypass an audience, and lets zxx past its caption', () => {
    const translated = {
      postClassification: { languages: ['es'] },
      translatedLanguages: ['en'],
    };
    expect(readableInViewerLanguages(translated, ['en'])).toBe(true);
    expect(readableInViewerLanguages({ ...translated, audienceLanguages: ['es'] }, ['en'])).toBe(
      false,
    );
    expect(
      readableInViewerLanguages(
        { postClassification: { languages: ['es'] }, audienceLanguages: ['zxx'] },
        ['en'],
      ),
    ).toBe(true);
  });

  it('derives the same keys as the post_engagement_ranks trigger', () => {
    expect(
      readableLanguageKeys({ classificationLanguages: ['es'], translatedLanguages: ['en'] }),
    ).toEqual(['es', 'en']);
    expect(
      readableLanguageKeys({ classificationLanguages: ['es'], audienceLanguages: ['es'] }),
    ).toEqual(['es']);
    expect(readableLanguageKeys({ audienceLanguages: ['und'] })).toEqual(['*']);
    expect(languageKeysAdmit(['*'], ['en'])).toBe(true);
    expect(languageKeysAdmit(['es'], ['en'])).toBe(false);
  });
});

describe('resolvePostAudience', () => {
  it('normalizes and dedupes tags, keeping zxx and und', async () => {
    expect(
      await resolvePostAudience({ audienceLanguages: ['es-ES', 'es-419', 'zxx', 'UND'] }, 'create'),
    ).toEqual({ ok: true, audienceLanguages: ['es', 'zxx', 'und'] });
  });

  it('refuses both fields, an invalid tag, and an empty list on create', async () => {
    expect(
      await resolvePostAudience({ audienceLanguages: ['es'], filmSlug: 'film' }, 'create'),
    ).toMatchObject({ ok: false, status: 400 });
    expect(await resolvePostAudience({ audienceLanguages: ['es', '!!'] }, 'create')).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await resolvePostAudience({ audienceLanguages: [] }, 'create')).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(await resolvePostAudience({ audienceLanguages: 'es' }, 'create')).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  it('clears on update with null or an empty list, and leaves it alone when absent', async () => {
    expect(await resolvePostAudience({ audienceLanguages: null }, 'update')).toEqual({
      ok: true,
      audienceLanguages: null,
    });
    expect(await resolvePostAudience({ audienceLanguages: [] }, 'update')).toEqual({
      ok: true,
      audienceLanguages: null,
    });
    expect(await resolvePostAudience({}, 'update')).toEqual({
      ok: true,
      audienceLanguages: undefined,
    });
  });

  it("derives a film's audience from its audio, and refuses an unknown film", async () => {
    expect(await resolvePostAudience({ filmSlug: 'missing-film' }, 'create')).toMatchObject({
      ok: false,
      status: 404,
    });

    film.entry = {
      film: { spokenAudioLanguages: ['en-US'], audioTracks: [{ language: 'es-419' }] },
    };
    expect(await resolvePostAudience({ filmSlug: 'big-film' }, 'create')).toEqual({
      ok: true,
      audienceLanguages: ['en', 'es'],
    });

    film.entry = { film: { spokenAudioLanguages: ['zxx'], audioTracks: [] } };
    expect(await resolvePostAudience({ filmSlug: 'wordless-film' }, 'update')).toEqual({
      ok: true,
      audienceLanguages: ['zxx'],
    });

    film.entry = { film: { spokenAudioLanguages: null, audioTracks: [] } };
    expect(await resolvePostAudience({ filmSlug: 'silent-record' }, 'create')).toMatchObject({
      ok: false,
      status: 400,
    });
  });
});

describe("a request's ?langs=", () => {
  const request = (query: Record<string, string>, accepted: string[] = []) =>
    requestLanguageCandidates({ query, acceptsLanguages: () => accepted } as never);

  it('is the reader-language set over Accept-Language, whole, and the account still wins', () => {
    const guest = request({ langs: 'fr-FR,es,de,it,pt' }, ['ja-JP']);
    expect(guest.listed).toEqual(['fr-FR', 'es', 'de', 'it', 'pt']);
    // The app's own list is not cut to the three-language fallback cap, as on Watch.
    expect(resolveViewerBaseLanguages([], guest)).toEqual(['fr', 'es', 'de', 'it', 'pt']);
    expect(resolveViewerBaseLanguages(['en-GB'], guest)).toEqual(['en']);
  });

  it('caps the header and ?lang fallbacks as before', () => {
    const plain = request({ lang: 'it' }, ['de-DE', 'fr-FR', 'es-ES', 'pt-PT']);
    expect(plain.listed).toBeUndefined();
    expect(resolveViewerBaseLanguages([], plain)).toEqual(['it', 'de', 'fr']);
  });
});
