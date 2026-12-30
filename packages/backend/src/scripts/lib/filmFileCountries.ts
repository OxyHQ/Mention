/**
 * A catalog film's files and the countries Oxy serves them in (docs/film-catalog.md "Geo-blocking").
 *
 * A film limited to some countries (`post_films.allowed_countries`) is shown by Mention's own surfaces
 * only there, but its files are public files of `@mention` on Oxy's CDN, which answers anyone who has an
 * address. Oxy lets an application limit its own content account's files to some countries
 * (`setUserMediaCountries`, docs/engineering/file-country-restriction.md in OxyHQ/oxy): `cloud.oxy.so` then
 * serves the file, its renditions and its HLS segments only there and answers `451` to any other viewer,
 * one whose country is unknown included. The seed marks EVERY file of a limited film before the film's
 * block says it is limited, and lifts the marks before the block says it is worldwide again, so no
 * address Mention names to a reader is ever playable outside the film's countries. Any failure of Oxy
 * stops the run before the block is written (fail closed) after putting the files already changed back,
 * and a block that cannot be written puts them back too: the files never say what the block does not.
 */

import type { MediaItem } from '@mention/shared-types';
import type { postFilms } from '../../db/schema/films';

/** What Oxy answers to the three calls (`UserMediaCountries` of `@oxy.so/core`). */
export interface FileCountries {
  id: string;
  allowedCountries: string[] | null;
  /** Whether every object the CDN serves for the file carries the limit yet. */
  applied: boolean;
}

/** The calls of `oxy.assets.actingFor({ accountId, requesterAccountId })` this module makes. */
export interface FileCountriesClient {
  setUserMediaCountries(
    accountId: string,
    fileId: string,
    allowedCountries: readonly string[],
  ): Promise<FileCountries>;
  userMediaCountries(accountId: string, fileId: string): Promise<FileCountries>;
  clearUserMediaCountries(accountId: string, fileId: string): Promise<FileCountries>;
}

/** Oxy's marking of a film's files failed or did not finish: the film is not written. */
export class FilmFileCountriesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FilmFileCountriesError';
  }
}

export interface FileCountriesOptions {
  /** Wraps each Oxy call (the seed sends it again when Oxy rate-limits it). Default: the call itself. */
  run?: <T>(call: () => Promise<T>) => Promise<T>;
  /** Waits between two reads of `applied`. */
  sleep?: (ms: number) => Promise<void>;
  /** How often `applied` is read, and how long a file may stay unmarked before the run stops. */
  pollMs?: number;
  timeoutMs?: number;
}

const POLL_MS = 3_000;
/** Oxy marks up to 20 s inline and finishes a large ladder in its sweep (a minute): wait for that, no longer. */
const TIMEOUT_MS = 180_000;

const direct = <T>(call: () => Promise<T>): Promise<T> => call();
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type FilmFileColumns = Pick<
  typeof postFilms.$inferSelect,
  | 'videoFileId'
  | 'posterFileId'
  | 'backdropFileId'
  | 'trailerFileId'
  | 'titleLogoFileId'
  | 'cardLandscapeFileId'
  | 'cardPortraitFileId'
  | 'titleLogos'
  | 'backdropPool'
>;

/**
 * Every file of a film, each once: the ones its block names (feature, poster, backdrop, preview, logos,
 * covers, the title logos per language and the backdrop pool) and the ones its post lists as media. What
 * Mention can name to a reader, so what a limit has to cover.
 */
export function filmFileIds(
  block: Partial<FilmFileColumns>,
  media: readonly Pick<MediaItem, 'id'>[] = [],
): string[] {
  const ids = [
    block.videoFileId,
    block.posterFileId,
    block.backdropFileId,
    block.trailerFileId,
    block.titleLogoFileId,
    block.cardLandscapeFileId,
    block.cardPortraitFileId,
    ...(block.titleLogos ?? []).map((logo) => logo.fileId),
    ...(block.backdropPool ?? []).map((backdrop) => backdrop.fileId),
    ...media.map((item) => item.id),
  ];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== ''))];
}

/** Puts the files back as they were before a change (what Oxy said of each when the change began). */
export type FileCountriesRestore = () => Promise<void>;

const noRestore: FileCountriesRestore = async () => undefined;

/** What Oxy holds for each file now: the list this application set, or null (the file is not limited). */
async function currentLimits(
  client: FileCountriesClient,
  accountId: string,
  fileIds: readonly string[],
  run: NonNullable<FileCountriesOptions['run']>,
): Promise<Map<string, string[] | null>> {
  const before = new Map<string, string[] | null>();
  for (const fileId of fileIds) {
    before.set(
      fileId,
      (await run(() => client.userMediaCountries(accountId, fileId))).allowedCountries,
    );
  }
  return before;
}

/**
 * Puts each file back to the list it had (none: its limit is lifted). A film's files change one by one,
 * so a change that stops halfway, or whose film block cannot be written after it, would otherwise leave
 * some files limited under a block that does not say so, which no later run looks for (the block decides
 * what a run does to the files).
 */
function restoreLimits(
  client: FileCountriesClient,
  accountId: string,
  before: ReadonlyMap<string, string[] | null>,
  run: NonNullable<FileCountriesOptions['run']>,
): FileCountriesRestore {
  return async () => {
    const failed: string[] = [];
    for (const [fileId, countries] of before) {
      try {
        await run(() =>
          countries && countries.length > 0
            ? client.setUserMediaCountries(accountId, fileId, countries)
            : client.clearUserMediaCountries(accountId, fileId),
        );
      } catch {
        failed.push(fileId);
      }
    }
    if (failed.length > 0) {
      throw new FilmFileCountriesError(
        `could not put the previous country limit back on ${failed.join(', ')}; check them with the file's countries before running the seed again`,
      );
    }
  };
}

/** Runs `change`; when it throws, puts the files back and throws the error (and what could not be put back). */
async function orRestored<T>(change: () => Promise<T>, restore: FileCountriesRestore): Promise<T> {
  try {
    return await change();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await restore();
    } catch (restoreError) {
      throw new FilmFileCountriesError(
        `${reason}; ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
      );
    }
    throw error;
  }
}

/**
 * Limits each of `fileIds` to `countries` and returns once Oxy says every object of each carries the
 * limit, with the function that puts the files back as they were (for the caller whose next write fails).
 * Throws {@link FilmFileCountriesError} (or Oxy's own error) at the first file Oxy refuses or does not
 * finish in time, after putting the files already changed back: the caller then writes nothing.
 */
export async function restrictFilmFiles(
  client: FileCountriesClient,
  accountId: string,
  fileIds: readonly string[],
  countries: readonly string[],
  options: FileCountriesOptions = {},
): Promise<FileCountriesRestore> {
  const { run = direct, sleep = wait, pollMs = POLL_MS, timeoutMs = TIMEOUT_MS } = options;
  if (countries.length === 0) {
    throw new FilmFileCountriesError('no country to limit the files to: release them instead');
  }
  const restore = restoreLimits(
    client,
    accountId,
    await currentLimits(client, accountId, fileIds, run),
    run,
  );
  const unmarked: string[] = [];
  await orRestored(async () => {
    for (const fileId of fileIds) {
      const result = await run(() => client.setUserMediaCountries(accountId, fileId, countries));
      if (!result.applied) unmarked.push(fileId);
    }
    // A video's ladder is finished by Oxy's sweep: read each file until every object carries the limit.
    const deadline = Date.now() + timeoutMs;
    while (unmarked.length > 0) {
      if (Date.now() >= deadline) {
        throw new FilmFileCountriesError(
          `Oxy has not marked every object of ${unmarked.join(', ')} for ${countries.join(', ')} after ${Math.round(timeoutMs / 1000)}s; ` +
            'nothing was written for the film, run it again',
        );
      }
      await sleep(pollMs);
      for (const fileId of [...unmarked]) {
        const state = await run(() => client.userMediaCountries(accountId, fileId));
        if (state.applied) unmarked.splice(unmarked.indexOf(fileId), 1);
      }
    }
  }, restore);
  return restore;
}

/**
 * Lifts the limit this application set on each of `fileIds` (an authority's order on the same bytes
 * stays); returns the function that puts the limits back, and does so itself when a file fails.
 */
export async function releaseFilmFiles(
  client: FileCountriesClient,
  accountId: string,
  fileIds: readonly string[],
  options: Pick<FileCountriesOptions, 'run'> = {},
): Promise<FileCountriesRestore> {
  const { run = direct } = options;
  const restore = restoreLimits(
    client,
    accountId,
    await currentLimits(client, accountId, fileIds, run),
    run,
  );
  await orRestored(async () => {
    for (const fileId of fileIds) {
      await run(() => client.clearUserMediaCountries(accountId, fileId));
    }
  }, restore);
  return restore;
}

/** What a run does to a film's files, from the countries stored now and the ones it will write. */
export type FileCountriesAction =
  /** Limit them (again: Oxy writes nothing for the same list, so a file that drifted is marked back). */
  | { kind: 'restrict'; countries: string[] }
  /** The film stops being limited: lift the marks. */
  | { kind: 'release' }
  /** Worldwide before and after: the files are not touched. */
  | { kind: 'none' };

/**
 * The action on a film's files for a run that leaves its block with `after` countries (null: worldwide)
 * where it has `before` now (null: worldwide, or not written yet). Limited stays marked on every run, so a
 * file added to the film or one that drifted is limited too; a worldwide film's files are only touched
 * when it was limited, so a worldwide catalog costs no Oxy call.
 */
export function fileCountriesAction(
  before: readonly string[] | null | undefined,
  after: readonly string[] | null | undefined,
): FileCountriesAction {
  if (after && after.length > 0) return { kind: 'restrict', countries: [...after] };
  return before && before.length > 0 ? { kind: 'release' } : { kind: 'none' };
}

/**
 * Carries out {@link fileCountriesAction} on `fileIds` and returns how to undo it: the caller whose film
 * block cannot be written afterwards calls it, so the files never say what the block does not. Nothing
 * is called for a worldwide film that stays so.
 */
export async function applyFileCountries(
  client: FileCountriesClient,
  accountId: string,
  fileIds: readonly string[],
  action: FileCountriesAction,
  options: FileCountriesOptions = {},
): Promise<FileCountriesRestore> {
  if (action.kind === 'restrict') {
    return restrictFilmFiles(client, accountId, fileIds, action.countries, options);
  }
  if (action.kind === 'release') return releaseFilmFiles(client, accountId, fileIds, options);
  return noRestore;
}
