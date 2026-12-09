import type { MediaCaption, MediaItem } from '@mention/shared-types';
import { inArray } from 'drizzle-orm';
import type { DatabaseOrTransaction } from '../postgres';
import { oxyFileCaptions } from '../schema/oxyFiles';

/**
 * A video's caption tracks as Oxy reports them (`oxy_file_captions`, keyed by
 * the Oxy file). Written by the post insert and the media enrichment job, read
 * by the post read (`readPostChildTables`) and carried to the resolver on
 * `MediaItem.captions`.
 */

/** One file's whole track set, as Oxy answered it (empty: Oxy says it has none). */
export interface FileCaptionSet {
  fileId: string;
  captions: MediaCaption[];
}

const MAX_LANG_LENGTH = 35;
const MAX_LABEL_LENGTH = 200;

/** A stored track, or nothing for an entry the table's checks would refuse. */
function storableTrack(caption: MediaCaption) {
  if (
    typeof caption.lang !== 'string' ||
    caption.lang.length === 0 ||
    caption.lang.length > MAX_LANG_LENGTH ||
    typeof caption.label !== 'string' ||
    typeof caption.readyAt !== 'string' ||
    Number.isNaN(Date.parse(caption.readyAt))
  ) {
    return undefined;
  }
  const label = caption.label.trim().slice(0, MAX_LABEL_LENGTH) || caption.lang;
  return {
    lang: caption.lang,
    label,
    auto: caption.auto === true,
    readyAt: new Date(caption.readyAt),
  };
}

/**
 * The track sets these media items carry from an Oxy answer: video items whose
 * `captions` Oxy filled (an empty array included, which clears). An item Oxy
 * did not answer for has no `captions` at all and contributes nothing.
 */
export function fileCaptionSets(items: readonly MediaItem[]): FileCaptionSet[] {
  const sets = new Map<string, MediaCaption[]>();
  for (const item of items) {
    if (item?.type !== 'video' || !Array.isArray(item.captions)) continue;
    if (typeof item.id !== 'string' || item.id.length === 0) continue;
    sets.set(item.id, item.captions);
  }
  return [...sets].map(([fileId, captions]) => ({ fileId, captions }));
}

/**
 * Replace each file's tracks with the set Oxy answered. Files are written in id
 * order, so two writers of overlapping sets lock in the same order.
 */
export async function replaceFileCaptions(
  db: DatabaseOrTransaction,
  sets: readonly FileCaptionSet[],
): Promise<void> {
  if (sets.length === 0) return;
  const ordered = [...sets].sort((a, b) =>
    a.fileId < b.fileId ? -1 : a.fileId > b.fileId ? 1 : 0,
  );
  await db.delete(oxyFileCaptions).where(
    inArray(
      oxyFileCaptions.fileId,
      ordered.map((set) => set.fileId),
    ),
  );
  const rows = ordered.flatMap((set) => {
    const byLang = new Map<string, NonNullable<ReturnType<typeof storableTrack>>>();
    for (const caption of set.captions) {
      const track = storableTrack(caption);
      if (track) byLang.set(track.lang, track);
    }
    return [...byLang.values()].map((track) => ({ fileId: set.fileId, ...track }));
  });
  if (rows.length > 0) await db.insert(oxyFileCaptions).values(rows);
}

/** The stored tracks of `fileIds`, keyed by file, ordered by language. */
export async function findFileCaptions(
  db: DatabaseOrTransaction,
  fileIds: readonly string[],
): Promise<Map<string, MediaCaption[]>> {
  const ids = [...new Set(fileIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select()
    .from(oxyFileCaptions)
    .where(inArray(oxyFileCaptions.fileId, ids))
    .orderBy(oxyFileCaptions.fileId, oxyFileCaptions.lang);
  return groupCaptions(rows);
}

/** Stored rows → each file's {@link MediaCaption}s (the stored shape, with `readyAt`). */
export function groupCaptions(
  rows: ReadonlyArray<{
    fileId: string;
    lang: string;
    label: string;
    auto: boolean;
    readyAt: Date;
  }>,
): Map<string, MediaCaption[]> {
  const byFile = new Map<string, MediaCaption[]>();
  for (const row of rows) {
    const caption: MediaCaption = {
      lang: row.lang,
      label: row.label,
      auto: row.auto,
      readyAt: row.readyAt.toISOString(),
    };
    const bucket = byFile.get(row.fileId);
    if (bucket) bucket.push(caption);
    else byFile.set(row.fileId, [caption]);
  }
  return byFile;
}

/** Whether two track sets say the same thing (order-insensitive). */
export function sameCaptions(
  a: readonly MediaCaption[] | undefined,
  b: readonly MediaCaption[] | undefined,
): boolean {
  const key = (set: readonly MediaCaption[] | undefined) =>
    JSON.stringify(
      [...(set ?? [])]
        .map((c) => [c.lang, c.label, c.auto === true, c.readyAt ?? null])
        .sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
  return key(a) === key(b);
}
