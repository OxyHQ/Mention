/**
 * One-shot: frees the space files nothing uses take in @mention's Oxy Files
 * (`OFFICIAL_CATALOG_ACCOUNT`, where Mention Watch's film catalog is stored):
 * a copy no film or post names (an unused transcode, a pipeline test's
 * duplicate), never a film's file, a post's media or anything Oxy says is held.
 *
 * It lists the account's whole library, trash included, through Oxy's service
 * API acting for the account (`oxy.assets.actingFor(…).listUserMedia`, ADR
 * 0066), and keeps every file that:
 *   - a film names (`post_films`: the feature, poster, backdrop, preview, card
 *     art, title logos and backdrop pool), or any post shows (`post_media`);
 *   - any application references in Oxy (`links`).
 * What is left is printed with its id, size, type and name. With `--apply` each
 * is deleted (`deleteUserMedia`), which Oxy refuses again for a file anything
 * holds. The account's usage is printed before and after.
 *
 * Runnable as a one-off task of the live service (it needs the database and Oxy):
 *   bun packages/backend/dist/src/scripts/pruneCatalogAccountFiles.js --operator-oxy-user-id=<id>            # plan
 *   … --apply=true --confirm=pruneCatalogAccountFiles                                                        # delete
 *   … --only=<file id>,…                                                                                       # these files only
 *
 * `--operator-oxy-user-id`: the person who operates @mention, on whose request Oxy acts for it.
 */

import { inArray } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { postFilms } from '../db/schema/films';
import { postMedia } from '../db/schema/postContent';
import { OFFICIAL_CATALOG_ACCOUNT } from '../services/watch/catalogPost';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'pruneCatalogAccountFiles';
const PAGE = 100;

/** One file of the account's library, as Oxy lists it. */
export interface LibraryFile {
  id: string;
  size: number;
  mime: string;
  status: string;
  originalName?: string | null;
  createdAt?: string;
  links?: unknown[];
  variants?: { size?: number }[];
}

/**
 * The files nothing uses: no film or post of Mention names them (`named`) and no application references them
 * in Oxy (`links`).
 */
export function unusedFiles(
  files: readonly LibraryFile[],
  named: ReadonlySet<string>,
): LibraryFile[] {
  return files.filter((file) => !named.has(file.id) && (file.links?.length ?? 0) === 0);
}

/** A file's bytes with its renditions, as the quota counts them. */
function storedBytes(file: LibraryFile): number {
  return (file.variants ?? []).reduce((sum, variant) => sum + (variant.size ?? 0), file.size);
}

/** Every file id a film of the catalog names, and every one any post shows among `ids`. */
async function namedFileIds(ids: readonly string[]): Promise<Set<string>> {
  const named = new Set<string>();
  const films = await getDb().select().from(postFilms);
  for (const film of films) {
    for (const id of [
      film.videoFileId,
      film.posterFileId,
      film.backdropFileId,
      film.trailerFileId,
      film.titleLogoFileId,
      film.cardLandscapeFileId,
      film.cardPortraitFileId,
      ...(film.titleLogos ?? []).map((logo) => logo.fileId),
      ...(film.backdropPool ?? []).map((variant) => variant.fileId),
    ]) {
      if (id) named.add(id);
    }
  }
  for (let start = 0; start < ids.length; start += 500) {
    const rows = await getDb()
      .select({ mediaId: postMedia.mediaId })
      .from(postMedia)
      .where(inArray(postMedia.mediaId, ids.slice(start, start + 500)));
    for (const row of rows) named.add(row.mediaId);
  }
  return named;
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['apply', 'operator-oxy-user-id', 'only']);
  const apply = booleanArg('apply', args.apply, false);
  const operatorId = args['operator-oxy-user-id']?.trim();
  if (!operatorId)
    throw new Error(
      "--operator-oxy-user-id is required: Oxy acts for @mention on a person's request",
    );
  const only = args.only
    ? new Set(
        args.only
          .split(',')
          .map((id) => id.trim())
          .filter(Boolean),
      )
    : null;
  try {
    assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: !apply });
    await connectPostgres();
    const oxy = getServiceOxyClient();
    const account = await oxy.users.byUsername(OFFICIAL_CATALOG_ACCOUNT.username, { cache: false });
    const accountId = String(account.id ?? '');
    if (!accountId) throw new Error(`@${OFFICIAL_CATALOG_ACCOUNT.username} did not resolve`);
    const assets = oxy.assets.actingFor({ accountId, requesterAccountId: operatorId });

    const before = await assets.userMediaUsage(accountId);
    logger.info(`[${SCRIPT_NAME}] usage before`, {
      totalUsedBytes: before.totalUsedBytes,
      totalLimitBytes: before.totalLimitBytes,
      reservedBytes: before.reservedBytes,
    });

    const library: LibraryFile[] = [];
    for (const status of [undefined, 'trash'] as const) {
      for (let offset = 0; ; offset += PAGE) {
        const page = await assets.listUserMedia(accountId, {
          limit: PAGE,
          offset,
          ...(status ? { status } : {}),
        });
        library.push(...(page.files as unknown as LibraryFile[]));
        if (!page.hasMore) break;
      }
    }
    const named = await namedFileIds(library.map((file) => file.id));
    const unused = unusedFiles(library, named).filter((file) => !only || only.has(file.id));
    logger.info(`[${SCRIPT_NAME}] library`, {
      files: library.length,
      named: library.filter((file) => named.has(file.id)).length,
      unused: unused.length,
      unusedBytes: unused.reduce((sum, file) => sum + storedBytes(file), 0),
    });
    for (const file of unused) {
      logger.info(`[${SCRIPT_NAME}] unused`, {
        id: file.id,
        bytes: storedBytes(file),
        size: file.size,
        mime: file.mime,
        status: file.status,
        name: file.originalName,
        createdAt: file.createdAt,
        apply,
      });
    }
    if (!apply) return;
    for (const file of unused) {
      try {
        await assets.deleteUserMedia(accountId, file.id);
        logger.info(`[${SCRIPT_NAME}] deleted`, { id: file.id, bytes: storedBytes(file) });
      } catch (error) {
        logger.warn(`[${SCRIPT_NAME}] kept`, { id: file.id, reason: (error as Error).message });
      }
    }
    const after = await assets.userMediaUsage(accountId);
    logger.info(`[${SCRIPT_NAME}] usage after`, {
      totalUsedBytes: after.totalUsedBytes,
      totalLimitBytes: after.totalLimitBytes,
      reservedBytes: after.reservedBytes,
    });
  } finally {
    await closeAdminScriptResources().catch(() => undefined);
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, error);
      process.exit(1);
    });
}
