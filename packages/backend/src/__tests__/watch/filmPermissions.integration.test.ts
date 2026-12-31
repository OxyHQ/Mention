import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { FILM_MONETIZATION_SQL } from '../../db/schema/filmMonetization';
import { postFilms } from '../../db/schema/films';
import { publishedFilm, toCatalogFilmDetail } from '../../services/watch/filmCatalog';
import {
  deriveFilmPermissions,
  FILM_LICENSES,
  type FilmLicenseId,
} from '../../services/watch/filmLicense';
import {
  assertFilmMayBeUsed,
  filmPostBarredFrom,
  filmPostsBarredFrom,
  FilmUseRefusedError,
  verifyStoredFilmPermissions,
} from '../../services/watch/filmPermissions';
import { PostType, PostVisibility } from '@mention/shared-types';
import { clearPostScope, postScope, seedPost, seedPosts } from '../helpers/postFixtures';
import { filmBlock } from '../helpers/filmFixtures';

// The ladder check asks the CDN (the suite is hermetic); `filmLadder.test.ts` covers it.
vi.mock('../../services/watch/filmLadder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/watch/filmLadder')>()),
  hlsLadderFinished: async () => true,
}));

const scope = postScope('film-permissions');

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await clearPostScope(scope);
  await closePostgres();
});

/** A catalog post with a film block of `licenseId`. */
async function film(
  slug: string,
  licenseId: FilmLicenseId,
  overrides: Parameters<typeof filmBlock>[3] = {},
): Promise<string> {
  const post = await seedPost(scope, { type: PostType.FILM, visibility: PostVisibility.CATALOG });
  await getDb()
    .insert(postFilms)
    .values(filmBlock(post.id, slug, licenseId, overrides));
  return post.id;
}

describe('the database’s derivation of what a film allows', () => {
  it('equals deriveFilmPermissions for every license, lock and written permission', async () => {
    const scopes = [[], ['ads'], ['paid'], ['promotion'], ['ads', 'paid', 'promotion']];
    const cases = (Object.keys(FILM_LICENSES) as FilmLicenseId[]).flatMap((licenseId) =>
      [false, true].flatMap((nonMonetizedLock) =>
        [null, '', '  ', 'private://permission'].flatMap((permissionDocUrl) =>
          scopes.map((permissionScope) => ({
            licenseId,
            nonMonetizedLock,
            permissionDocUrl,
            permissionScope,
            allowsCommercial: FILM_LICENSES[licenseId].allowsCommercial,
          })),
        ),
      ),
    );
    // The column expressions themselves, evaluated over every case (constants, so inlined).
    const literal = (c: (typeof cases)[number], index: number) =>
      `(${index}, ${c.allowsCommercial}, ${c.nonMonetizedLock}, ${
        c.permissionDocUrl === null ? 'NULL' : `'${c.permissionDocUrl}'`
      }::text, ARRAY[${c.permissionScope.map((s) => `'${s}'`).join(',')}]::text[])`;
    const rows = (await getDb().execute(
      sql.raw(`
      select n,
        (${FILM_MONETIZATION_SQL.ads}) as ads,
        (${FILM_MONETIZATION_SQL.paywall}) as paywall,
        (${FILM_MONETIZATION_SQL.promotion}) as promotion
      from (values ${cases.map(literal).join(', ')}) as t(n, allows_commercial, non_monetized_lock, permission_doc_url, permission_scope)
    `),
    )) as unknown as { n: number; ads: boolean; paywall: boolean; promotion: boolean }[];
    expect(rows).toHaveLength(cases.length);
    for (const row of rows) {
      const c = cases[row.n];
      const derived = deriveFilmPermissions({
        ...c,
        licenseName: null,
        licenseUrl: null,
        allowsDerivatives: true,
        shareAlike: false,
        requiresAttribution: true,
      });
      expect({ ...c, ads: row.ads, paywall: row.paywall, promotion: row.promotion }).toEqual({
        ...c,
        ads: derived.allowsAds,
        paywall: derived.allowsPaywall,
        promotion: derived.allowsPromotion,
      });
    }
  });

  it('stores them on the film block as the migration derives them, and follows an edit of the lock or the permission', async () => {
    const id = await film('nc-sa-film', 'CC-BY-NC-SA-3.0', { nonMonetizedLock: true });
    const read = async () =>
      (await getDb().select().from(postFilms).where(eq(postFilms.postId, id)))[0];
    expect(await read()).toMatchObject({
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      requiresAttribution: true,
      shareAlike: true,
    });
    // A written permission set on the row (never in code) is seen at once, with no seed run.
    await getDb()
      .update(postFilms)
      .set({ permissionDocUrl: 'private://permission', permissionScope: ['ads'] })
      .where(eq(postFilms.postId, id));
    // The lock still wins.
    expect(await read()).toMatchObject({ allowsAds: false });
    await getDb()
      .update(postFilms)
      .set({ nonMonetizedLock: false })
      .where(eq(postFilms.postId, id));
    expect(await read()).toMatchObject({
      allowsAds: true,
      allowsPaywall: false,
      allowsPromotion: false,
    });
  });

  it('refuses a write to a derived column, so no code path can set them by hand', async () => {
    const id = await film('derived-film', 'CC-BY-4.0');
    await expect(
      getDb()
        .update(postFilms)
        .set({ allowsAds: false } as never)
        .where(eq(postFilms.postId, id)),
    ).rejects.toThrow();
  });

  it('is what the Watch API states for the film', async () => {
    const post = await seedPost(scope, {
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
      content: {
        variants: [{ tag: 'en', source: 'author', text: 'Film' }],
        media: [
          {
            id: '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b',
            type: 'video',
            hlsReadyAt: '2026-12-01T12:00:00.000Z',
            width: 1920,
            height: 1080,
            durationSec: 600,
          },
        ],
      },
    });
    await getDb()
      .insert(postFilms)
      .values(filmBlock(post.id, 'api-nc-film', 'CC-BY-NC-ND-3.0', { nonMonetizedLock: true }));
    const entry = await publishedFilm('api-nc-film');
    expect(entry?.film.postId).toBe(post.id);
    expect(entry && toCatalogFilmDetail(entry)?.permissions).toEqual({
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      allowsDerivatives: false,
      requiresShareAlike: false,
      requiresAttribution: true,
    });
  });
});

describe('the guard for any surface that would monetize a film', () => {
  it('bars an NC film from ads, a paywall and promotion, lets a permissive one through, and ignores no film', async () => {
    const nc = await film('guard-nc-film', 'CC-BY-NC-SA-3.0', { nonMonetizedLock: true });
    const open = await film('guard-open-film', 'CC-BY-4.0');
    const text = (await seedPost(scope)).id;
    for (const use of ['ads', 'paywall', 'promotion'] as const) {
      expect([...(await filmPostsBarredFrom(use, [nc, open, text]))], use).toEqual([nc]);
      expect(await filmPostBarredFrom(use, nc)).toBe(true);
      expect(await filmPostBarredFrom(use, open)).toBe(false);
      await expect(assertFilmMayBeUsed(nc, use)).rejects.toBeInstanceOf(FilmUseRefusedError);
      await expect(assertFilmMayBeUsed(open, use)).resolves.toBeUndefined();
      await expect(assertFilmMayBeUsed(text, use)).resolves.toBeUndefined();
    }
    expect((await filmPostsBarredFrom('ads', [])).size).toBe(0);
  });

  it('a written permission opens exactly the use it names, for a film that is not locked', async () => {
    const id = await film('guard-permitted-film', 'CC-BY-NC-SA-4.0', {
      permissionDocUrl: 'private://permission',
      permissionScope: ['ads'],
    });
    expect(await filmPostBarredFrom('ads', id)).toBe(false);
    expect(await filmPostBarredFrom('paywall', id)).toBe(true);
    expect(await filmPostBarredFrom('promotion', id)).toBe(true);
  });

  it('is checked against the seed’s own rule: a stored block that drifts from its license is refused', async () => {
    const id = await film('guard-drift-film', 'CC-BY-NC-SA-3.0', { nonMonetizedLock: true });
    await expect(verifyStoredFilmPermissions(id)).resolves.toBeUndefined();
    // An operator edit that claims commercial rights the license table does not give.
    await getDb().update(postFilms).set({ allowsCommercial: true }).where(eq(postFilms.postId, id));
    await expect(verifyStoredFilmPermissions(id)).rejects.toThrow(/allowsCommercial/);
    await expect(verifyStoredFilmPermissions('no-such-film')).rejects.toThrow(/no film block/);
  });
});

describe('what is not a film', () => {
  it('has no block to limit it', async () => {
    const [post] = await seedPosts(scope, [{}]);
    expect(await filmPostBarredFrom('promotion', post.id)).toBe(false);
  });
});
