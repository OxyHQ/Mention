/**
 * One-shot, idempotent: writes the films of Mention Watch's catalog (`services/watch/catalogFilms.ts`)
 * as posts of the official account (`OFFICIAL_CATALOG_ACCOUNT`, @mention), docs/film-catalog.md.
 *
 * For a film not in the catalog yet it downloads the film's file, cuts its 16:9 backdrop and 2:3
 * poster from frames of the film and a short muted preview (ffmpeg, in the image), stores all four
 * in @mention's Oxy Files (Mention's declared `oxy:files` for the account, ADR 0066: the large
 * upload, which resumes and deduplicates by content), then writes the film's post (type `film`,
 * visibility `catalog`, the files as its media) and its film block (`post_films`) in one
 * transaction, and asks for the media's metadata (size, duration, the HLS ladder) as any video
 * post does. For a film already there it rewrites the film block's words, credits, rights and
 * countries from the definition and refreshes the media's metadata; its files stay.
 *
 * Runnable as a one-off task of the live service (it needs the database and Oxy):
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js                       # plan: what it would do
 *   bun packages/backend/dist/src/scripts/seedCatalogFilms.js --apply=true --confirm=seedCatalogFilms
 *   … --slug=pendatang                                                              # one film only
 *   … --operator-oxy-user-id=<id>        the person who operates @mention, on whose request the files are stored
 *
 * Oxy acts for an account only on a person's request (ADR 0066: the principal is a personal account, and
 * when the account acted on is another one, that person holds `account:act_as` over it). @mention is not
 * a personal account, so storing in its files names the person who operates it, as the Telegram import
 * names a channel's operator; Oxy checks that they operate @mention when the upload is made.
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { PostType, PostVisibility, type MediaItem } from '@mention/shared-types';
import { connectPostgres, getDb } from '../db/postgres';
import { insertPostRecord } from '../db/posts/postRepository';
import { postFilms } from '../db/schema/films';
import {
  enqueueMediaMetadataEnrich,
  patchPostMediaMetadata,
} from '../services/media/mediaMetadataEnrichJob';
import { CATALOG_FILMS, type CatalogFilmDefinition } from '../services/watch/catalogFilms';
import { OFFICIAL_CATALOG_ACCOUNT } from '../services/watch/catalogPost';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'seedCatalogFilms';
/** Wikimedia asks automated clients to name themselves. */
const USER_AGENT = 'MentionCatalog/1.0 (https://mention.org)';

/** Run a command; its standard output, or a throw with its standard error. */
function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0
        ? resolve(out)
        : reject(new Error(`${command} exited ${code}: ${err.slice(-2000)}`)),
    );
  });
}

/** The file at `url`, streamed to `path` (never whole in memory). */
async function download(url: string, path: string): Promise<number> {
  const response = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, redirect: 'follow' });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  await Bun.write(path, response);
  return (await stat(path)).size;
}

interface Probe {
  width: number;
  height: number;
  durationSec: number;
}

async function probe(path: string): Promise<Probe> {
  const json = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height:format=duration',
      '-of',
      'json',
      path,
    ]),
  ) as { streams?: { width?: number; height?: number }[]; format?: { duration?: string } };
  const stream = json.streams?.[0];
  const durationSec = Number(json.format?.duration);
  if (!stream?.width || !stream.height || !Number.isFinite(durationSec)) {
    throw new Error(`ffprobe could not read ${path}`);
  }
  return { width: stream.width, height: stream.height, durationSec };
}

/** The ffmpeg crop of a frame to `ratio` (width / height), centred on `centerX` (0–1). */
export function cropFilter(ratio: number, centerX = 0.5): string {
  // As wide as the frame allows at its full height, else as tall as it allows at its full width.
  const w = `min(iw\\,ih*${ratio})`;
  const h = `min(ih\\,iw/${ratio})`;
  const x = `max(0\\,min(iw-${w}\\,iw*${centerX}-${w}/2))`;
  return `crop=${w}:${h}:${x}:(ih-${h})/2`;
}

/** The film's artwork and preview, cut from its file into `dir`. */
async function cutArtwork(source: string, dir: string, film: CatalogFilmDefinition) {
  const backdrop = join(dir, `${film.slug}-backdrop.jpg`);
  const poster = join(dir, `${film.slug}-poster.jpg`);
  const trailer = join(dir, `${film.slug}-preview.mp4`);
  const frame = (at: number, filter: string, out: string) =>
    run('ffmpeg', [
      '-nostdin',
      '-loglevel',
      'error',
      '-ss',
      String(at),
      '-i',
      source,
      '-frames:v',
      '1',
      '-vf',
      filter,
      '-q:v',
      '3',
      '-strict',
      'unofficial',
      '-y',
      out,
    ]);
  await frame(
    film.backdrop.at,
    `${cropFilter(16 / 9, film.backdrop.centerX)},scale=1920:-2`,
    backdrop,
  );
  await frame(film.poster.at, `${cropFilter(2 / 3, film.poster.centerX)},scale=1000:-2`, poster);
  // Muted (it plays on hover), H.264 so every browser and TV plays it, its start fast.
  await run('ffmpeg', [
    '-nostdin',
    '-loglevel',
    'error',
    '-ss',
    String(film.trailer.at),
    '-t',
    String(film.trailer.seconds),
    '-i',
    source,
    '-an',
    '-vf',
    `${cropFilter(16 / 9)},scale=1280:-2`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '25',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-y',
    trailer,
  ]);
  return { backdrop, poster, trailer };
}

/** A file stored in @mention's Oxy Files, public. */
async function store(
  accountId: string,
  path: string,
  mime: string,
  operatorId?: string,
): Promise<string> {
  const result = await getServiceOxyClient()
    .assets.actingFor({ accountId, ...(operatorId ? { requesterAccountId: operatorId } : {}) })
    .uploadUserMediaLarge(accountId, path, {
      mime,
      filename: path.split('/').pop(),
      visibility: 'public',
    });
  logger.info(`[${SCRIPT_NAME}] stored`, {
    file: result.file.id,
    path: path.split('/').pop(),
    deduplicated: result.deduplicated,
  });
  return result.file.id;
}

/** The film block's words, credits, rights and countries, from its definition. */
function filmFields(film: CatalogFilmDefinition) {
  return {
    kind: film.kind,
    title: film.title,
    synopsis: film.synopsis,
    year: film.year,
    runtimeMinutes: film.runtimeMinutes,
    director: film.director,
    genres: film.genres,
    licenseName: film.license.name,
    licenseUrl: film.license.url,
    attribution: film.attribution,
    rightsSourceUrl: film.rights.sourceUrl,
    rightsLicensor: film.rights.licensor,
    rightsLicense: film.rights.license,
    rightsNotes: film.rights.notes,
    allowedCountries: film.allowedCountries,
    federate: false,
    catalogStatus: 'published' as const,
    featuredRank: film.featuredRank,
  };
}

/** Writes one new film: its files, its post and its film block. Returns the post id. */
async function createFilm(
  film: CatalogFilmDefinition,
  accountId: string,
  operatorId?: string,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `catalog-${film.slug}-`));
  try {
    const source = join(dir, `${film.slug}.${film.download.mime === 'video/mp4' ? 'mp4' : 'webm'}`);
    const bytes = await download(film.download.url, source);
    logger.info(`[${SCRIPT_NAME}] downloaded`, { slug: film.slug, bytes });
    const facts = await probe(source);
    const art = await cutArtwork(source, dir, film);
    const [posterFacts, backdropFacts, trailerFacts] = await Promise.all([
      probe(art.poster).catch(() => undefined),
      probe(art.backdrop).catch(() => undefined),
      probe(art.trailer),
    ]);
    // One upload at a time: the feature is gigabytes.
    const videoFileId = await store(accountId, source, film.download.mime, operatorId);
    const posterFileId = await store(accountId, art.poster, 'image/jpeg', operatorId);
    const backdropFileId = await store(accountId, art.backdrop, 'image/jpeg', operatorId);
    const trailerFileId = await store(accountId, art.trailer, 'video/mp4', operatorId);

    const media: MediaItem[] = [
      {
        id: videoFileId,
        type: 'video',
        width: facts.width,
        height: facts.height,
        durationSec: facts.durationSec,
        mime: film.download.mime,
        alt: film.title,
      },
      {
        id: posterFileId,
        type: 'image',
        ...(posterFacts ? { width: posterFacts.width, height: posterFacts.height } : {}),
        alt: `${film.title}: a frame of the film`,
      },
      {
        id: backdropFileId,
        type: 'image',
        ...(backdropFacts ? { width: backdropFacts.width, height: backdropFacts.height } : {}),
        alt: `${film.title}: a frame of the film`,
      },
      {
        id: trailerFileId,
        type: 'video',
        width: trailerFacts.width,
        height: trailerFacts.height,
        durationSec: trailerFacts.durationSec,
        mime: 'video/mp4',
        alt: `${film.title}: a preview`,
      },
    ];
    const english = film.synopsis.find((text) => text.language === 'en')?.text ?? '';
    const postId = await getDb().transaction(async (tx) => {
      const post = await insertPostRecord(
        {
          oxyUserId: accountId,
          authorship: [{ oxyUserId: accountId, role: 'owner', status: 'accepted' }],
          type: PostType.FILM,
          visibility: PostVisibility.CATALOG,
          status: 'published',
          language: 'en',
          replyPermission: ['nobody'],
          quotesDisabled: true,
          content: {
            variants: [{ tag: 'en', source: 'author', text: `${film.title}\n\n${english}` }],
            media,
          },
        },
        tx,
      );
      await tx.insert(postFilms).values({
        postId: post.id,
        slug: film.slug,
        videoFileId,
        posterFileId,
        backdropFileId,
        trailerFileId,
        ...filmFields(film),
      });
      return post.id;
    });
    return postId;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['apply', 'slug', 'operator-oxy-user-id']);
  const operatorId = args['operator-oxy-user-id']?.trim() || undefined;
  const apply = booleanArg('apply', args.apply, false);
  const films = CATALOG_FILMS.filter((film) => !args.slug || film.slug === args.slug);
  if (!films.length) throw new Error(`no film with slug ${args.slug}`);
  try {
    assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: !apply });
    await connectPostgres();
    const account = await getServiceOxyClient().users.byUsername(
      OFFICIAL_CATALOG_ACCOUNT.username,
      {
        cache: false,
      },
    );
    const accountId = String(account.id ?? '');
    if (!accountId) throw new Error(`@${OFFICIAL_CATALOG_ACCOUNT.username} did not resolve`);
    for (const film of films) {
      const [existing] = await getDb()
        .select({ postId: postFilms.postId })
        .from(postFilms)
        .where(eq(postFilms.slug, film.slug))
        .limit(1);
      logger.info(`[${SCRIPT_NAME}] ${existing ? 'update' : 'create'}`, {
        slug: film.slug,
        apply,
        accountId,
        postId: existing?.postId,
      });
      if (!apply) continue;
      const postId = existing
        ? (await getDb()
            .update(postFilms)
            .set({ ...filmFields(film), updatedAt: new Date() })
            .where(eq(postFilms.postId, existing.postId)),
          existing.postId)
        : await createFilm(film, accountId, operatorId);
      // Oxy's facts and the HLS stamp, now if it has them, else when its ladder is made.
      const pending = await patchPostMediaMetadata(postId).catch(() => true);
      if (pending) await enqueueMediaMetadataEnrich(postId).catch(() => false);
      logger.info(`[${SCRIPT_NAME}] done`, { slug: film.slug, postId, metadataPending: pending });
    }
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
