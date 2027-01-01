/**
 * What `seedCatalogFilms` would write on a film already in the catalog, field by field
 * (docs/film-catalog.md "Adding or changing a film"): the film block a definition asks for, the
 * field groups an `--only` run is limited to, the comparison with the stored row, and the lines a
 * plan prints. Pure: the script reads the row and writes the changes.
 */

import type { postFilms, StoredFilmTitleLogo } from '../../db/schema/films';
import type { CatalogFilmDefinition } from '../../services/watch/catalogFilms';
import { normalizeAllowedCountries } from '../../services/watch/filmAvailability';
import { FILM_LICENSES } from '../../services/watch/filmLicense';

type FilmInsert = typeof postFilms.$inferInsert;
type FilmRow = typeof postFilms.$inferSelect;
export type FilmColumn = keyof FilmInsert & keyof FilmRow;

/**
 * The film block's fields a definition writes, by the group `--only` names them with. `media` has
 * no column: it is the refresh of the post's media facts from Oxy. A column in no group (the
 * written permission, the series, `federate`) is never rewritten on a film already there.
 */
export const FILM_FIELD_GROUPS = {
  details: [
    'kind',
    'title',
    'synopsis',
    'year',
    'runtimeMinutes',
    'genres',
    'ageRating',
    'sensitiveContent',
    'spokenAudioLanguages',
  ],
  credits: ['director', 'attribution', 'attributionText'],
  rights: [
    'licenseId',
    'licenseName',
    'licenseUrl',
    'allowsCommercial',
    'allowsDerivatives',
    'shareAlike',
    'requiresAttribution',
    'sourceUrl',
    'rightsHolder',
    'rightsSourceUrl',
    'rightsLicensor',
    'rightsLicense',
    'rightsNotes',
    'nonMonetizedLock',
    'allowedCountries',
  ],
  catalog: ['catalogStatus', 'featuredRank'],
  intro: ['introStart', 'introEnd'],
  subtitles: ['subtitles'],
  /**
   * Its audio tracks and the feature file that carries them. Never part of a run that names no group:
   * a change here encodes and stores the feature again (`--only=audio`).
   */
  audio: ['audioTracks', 'videoFileId'],
  art: [
    'logoPosition',
    'logoScale',
    'logoInk',
    'titleLogos',
    'backdropPool',
    'titleLogoFileId',
    'posterFileId',
    'backdropFileId',
    'trailerFileId',
    'cardLandscapeFileId',
    'cardPortraitFileId',
  ],
  media: [],
} as const satisfies Record<string, readonly FilmColumn[]>;

export type FilmFieldGroup = keyof typeof FILM_FIELD_GROUPS;
export const FILM_FIELD_GROUP_NAMES = Object.keys(FILM_FIELD_GROUPS) as FilmFieldGroup[];

/** Every group but the ones named: null. */
export type FilmFieldScope = ReadonlySet<FilmFieldGroup> | null;

const GROUP_NAMES = new Set<string>(FILM_FIELD_GROUP_NAMES);

export function inScope(scope: FilmFieldScope, group: FilmFieldGroup): boolean {
  return !scope || scope.has(group);
}

/** `--only=intro,subtitles`: the groups named, each once; absent: every group (null). */
export function parseOnlyArg(value: string | undefined): FilmFieldScope {
  if (value === undefined) return null;
  const names = value.split(',').map((name) => name.trim());
  const unknown = names.filter((name) => !GROUP_NAMES.has(name));
  if (!value.trim() || unknown.length) {
    throw new Error(
      `--only takes a comma list of ${FILM_FIELD_GROUP_NAMES.join(', ')}; got "${value}"`,
    );
  }
  return new Set(names as FilmFieldGroup[]);
}

/**
 * The film block's fields from its definition. `catalogStatus` only when the film is being created
 * (published unless the definition says otherwise) or the definition asks for one: an existing
 * film keeps the status an operator gave it. The lock is only ever turned on. A written permission
 * (`permissionDocUrl`, `permissionScope`) is never set here: it is private and stays as stored.
 */
export function definedFilmFields(
  film: CatalogFilmDefinition,
  { creating, scope = null }: { creating: boolean; scope?: FilmFieldScope },
) {
  const license = FILM_LICENSES[film.licenseId];
  const status = film.catalogStatus ?? (creating ? ('published' as const) : undefined);
  return {
    logoPosition: film.logoPosition ?? null,
    logoScale: film.logoScale ?? null,
    logoInk: film.logoInk ?? null,
    kind: film.kind,
    title: film.title,
    synopsis: film.synopsis,
    year: film.year,
    runtimeMinutes: film.runtimeMinutes,
    director: film.director,
    genres: film.genres,
    licenseId: film.licenseId,
    licenseName: license.name,
    licenseUrl: license.url,
    sourceUrl: film.rights.sourceUrl,
    attributionText: film.attribution,
    rightsHolder: film.rights.licensor,
    allowsCommercial: license.allowsCommercial,
    allowsDerivatives: license.allowsDerivatives,
    shareAlike: license.shareAlike,
    requiresAttribution: license.requiresAttribution,
    ageRating: film.ageRating ?? null,
    sensitiveContent: film.sensitiveContent ?? false,
    introStart: film.intro?.startSec ?? null,
    introEnd: film.intro?.endSec ?? null,
    ...(film.nonMonetizedLock ? { nonMonetizedLock: true } : {}),
    attribution: film.attribution,
    rightsSourceUrl: film.rights.sourceUrl,
    rightsLicensor: film.rights.licensor,
    rightsLicense: license.name,
    rightsNotes: film.rights.notes,
    // Upper-cased, checked and sorted; none or an empty list is null (worldwide). Throws on a code that is not a
    // country, so only for a run that writes the `rights` group: a run limited to other groups never reads it.
    ...(inScope(scope, 'rights')
      ? { allowedCountries: normalizeAllowedCountries(film.allowedCountries) }
      : {}),
    ...(creating ? { federate: false } : {}),
    ...(status ? { catalogStatus: status } : {}),
    featuredRank: film.featuredRank,
    spokenAudioLanguages: film.spokenAudioLanguages,
  } satisfies Partial<FilmInsert>;
}

/** The roles a film's existing files are named for on the command line. */
export const FILE_ROLES = [
  'video',
  'poster',
  'backdrop',
  'trailer',
  'logo',
  'cardLandscape',
  'cardPortrait',
] as const;
export type FileRole = (typeof FILE_ROLES)[number];

/** The film block's column for a role. */
export const FILE_COLUMN = {
  video: 'videoFileId',
  poster: 'posterFileId',
  backdrop: 'backdropFileId',
  trailer: 'trailerFileId',
  logo: 'titleLogoFileId',
  cardLandscape: 'cardLandscapeFileId',
  cardPortrait: 'cardPortraitFileId',
} as const satisfies Record<FileRole, FilmColumn>;

/**
 * The artwork columns a definition (or the flags over it) names: its title logos and backdrop pool,
 * only when it names them (a definition naming none leaves what is stored), and files named by role.
 * The feature's own file stays as written. The original title logo wins over `--logo-file-id`.
 */
export function artFields(
  film: CatalogFilmDefinition,
  files: Partial<Record<FileRole, { id: string }>> = {},
): Partial<FilmInsert> {
  const logos = film.titleLogos ?? [];
  const original = logos.find((logo) => logo.original);
  const named: Partial<FilmInsert> = {};
  for (const role of FILE_ROLES) {
    const id = files[role]?.id;
    if (role !== 'video' && id) named[FILE_COLUMN[role]] = id;
  }
  return {
    ...named,
    ...(logos.length
      ? {
          titleLogos: logos.map((logo) => ({
            language: logo.language,
            fileId: logoFileId(logo),
            title: logo.title,
            alt: logo.alt,
            source: logo.source,
            ...(logo.credit ? { credit: logo.credit } : {}),
          })),
        }
      : {}),
    ...(film.backdropPool?.length
      ? { backdropPool: film.backdropPool.map(({ key, fileId }) => ({ key, fileId })) }
      : {}),
    ...(original ? { titleLogoFileId: logoFileId(original) } : {}),
  };
}

type TitleLogo = NonNullable<CatalogFilmDefinition['titleLogos']>[number];

/** A logo's file; one still named by its asset (not stored yet) as `asset:<name>`, which no stored file equals. */
function logoFileId(logo: TitleLogo): string {
  return 'fileId' in logo ? logo.fileId : `asset:${logo.asset}`;
}

/**
 * For a plan, which uploads nothing: each title logo named by its asset takes the file stored for its
 * language, since storing the same asset again names the same file (the upload deduplicates by
 * content). A logo with none stored for its language stays named by its asset, a change the plan shows.
 */
export function plannedLogos(
  film: CatalogFilmDefinition,
  stored: readonly StoredFilmTitleLogo[] | null | undefined,
): CatalogFilmDefinition {
  if (!film.titleLogos?.some((logo) => 'asset' in logo)) return film;
  const titleLogos = film.titleLogos.map((logo): TitleLogo => {
    if (!('asset' in logo)) return logo;
    const fileId = stored?.find((item) => item.language === logo.language)?.fileId;
    if (!fileId) return logo;
    const { asset: _asset, ...rest } = logo;
    return { ...rest, fileId };
  });
  return { ...film, titleLogos };
}

/** One field a run would write: its group, its column, what is stored and what the definition asks. */
export interface FilmFieldChange {
  group: FilmFieldGroup;
  field: FilmColumn;
  from: unknown;
  to: unknown;
}

/** A value as JSON compares it: object keys sorted (jsonb reorders them), undefined as null. */
function canonical(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

/** Whether a stored value is what the definition asks: equal as JSON, a `real` to its precision. */
export function sameValue(stored: unknown, wanted: unknown): boolean {
  if (typeof stored === 'number' && typeof wanted === 'number') {
    return stored === wanted || Math.fround(stored) === Math.fround(wanted);
  }
  return JSON.stringify(canonical(stored)) === JSON.stringify(canonical(wanted));
}

/** The fields of `wanted` in scope whose stored value differs, in the groups' order. */
export function filmChanges(
  wanted: Partial<FilmInsert>,
  stored: Partial<FilmRow>,
  scope: FilmFieldScope,
): FilmFieldChange[] {
  const changes: FilmFieldChange[] = [];
  for (const group of FILM_FIELD_GROUP_NAMES) {
    if (!inScope(scope, group)) continue;
    for (const field of FILM_FIELD_GROUPS[group] as readonly FilmColumn[]) {
      if (!(field in wanted)) continue;
      const to = wanted[field];
      const from = stored[field];
      if (!sameValue(from, to)) changes.push({ group, field, from: from ?? null, to: to ?? null });
    }
  }
  return changes;
}

/** Text over this many characters is shown abridged, with its length. */
const LONG_TEXT = 60;
/** How much of a long text a line shows, and how much of it comes before the first difference. */
const EXCERPT = 48;
const LEAD = 16;

/** A value for a plan's line, long text abridged from `at` (where it first differs from the other side). */
export function showValue(value: unknown, at = 0): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') {
    if (value.length <= LONG_TEXT) return JSON.stringify(value);
    const start = Math.max(0, Math.min(at - LEAD, value.length - EXCERPT));
    const end = start + EXCERPT;
    const excerpt = `${start > 0 ? '…' : ''}${value.slice(start, end)}${end < value.length ? '…' : ''}`;
    return `${JSON.stringify(excerpt)} (${value.length} chars)`;
  }
  if (typeof value !== 'object') return String(value);
  const json = JSON.stringify(canonical(value));
  return json.length <= LONG_TEXT * 2
    ? json
    : `${json.slice(0, LONG_TEXT * 2 - 12)}… (${json.length} chars)`;
}

/** The key a list's items are told apart by (`language`, `key`), when each has a distinct one. */
function itemKey(...lists: unknown[]): 'language' | 'key' | null {
  if (!lists.some((list) => Array.isArray(list) && list.length)) return null;
  for (const key of ['language', 'key'] as const) {
    const keyed = lists.every((list) => {
      if (list == null) return true;
      if (!Array.isArray(list)) return false;
      const keys = list.map((item) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>)[key] : undefined,
      );
      return keys.every((k) => typeof k === 'string') && new Set(keys).size === keys.length;
    });
    if (keyed) return key;
  }
  return null;
}

/** Old → new, two long texts each shown around the first character where they differ. */
function showPair(from: unknown, to: unknown): string {
  if (typeof from !== 'string' || typeof to !== 'string') {
    return `${showValue(from)} → ${showValue(to)}`;
  }
  let at = 0;
  while (at < from.length && at < to.length && from[at] === to[at]) at += 1;
  return `${showValue(from, at)} → ${showValue(to, at)}`;
}

/**
 * A change as a plan prints it: `group.field: old → new`; a list of items by language or key
 * (synopsis, subtitles, title logos, backdrop pool) item by item, `+` added, `-` removed, `~` changed.
 */
export function describeChange(change: FilmFieldChange): string[] {
  const name = `${change.group}.${change.field}`;
  const key = itemKey(change.from, change.to);
  if (!key) return [`${name}: ${showPair(change.from, change.to)}`];
  type Item = Record<string, unknown>;
  const byKey = (list: unknown) =>
    new Map(((list as Item[] | null) ?? []).map((item) => [String(item[key]), item]));
  const from = byKey(change.from);
  const to = byKey(change.to);
  const lines: string[] = [];
  for (const [id, item] of from) {
    if (!to.has(id)) lines.push(`${name} -${id}: ${showValue(item)}`);
  }
  for (const [id, item] of to) {
    const old = from.get(id);
    if (!old) {
      lines.push(`${name} +${id}: ${showValue(item)}`);
      continue;
    }
    for (const field of new Set([...Object.keys(old), ...Object.keys(item)])) {
      if (field === key || sameValue(old[field], item[field])) continue;
      lines.push(`${name} ~${id}.${field}: ${showPair(old[field], item[field])}`);
    }
  }
  // Same items in another order.
  return lines.length ? lines : [`${name}: reordered`];
}
