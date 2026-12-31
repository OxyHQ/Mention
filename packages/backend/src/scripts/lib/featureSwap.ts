/**
 * How the seed replaces the feature of a film that is already in the catalog without taking it off
 * the page (docs/film-catalog.md "Replacing a feature"). PURE, or given what it reads: the seed
 * stores the new file, and the film keeps playing its old one until the new file's whole ladder is
 * stored; only then does the film's block and its post name the new file, in one transaction.
 *
 * Why: Oxy publishes a ladder rung by rung, and the catalog shows a film only with its whole ladder
 * (`services/watch/filmLadder.ts`). A file named before its ladder is whole would hide the film for
 * as long as the ladder takes (an hour for a feature-length 1080p).
 */

import { createHash } from 'node:crypto';
import type { MediaItem } from '@mention/shared-types';
import type { CatalogFilmDefinition } from '../../services/watch/catalogFilms';
import { isExtraAudio } from '../../services/watch/filmAudio';
import type { LadderState } from '../../services/watch/filmLadder';

/** A file of the account's library, as far as the pick needs. */
export interface StagedCandidate {
  id: string;
  status: string;
  originalName?: string | null;
  createdAt?: string;
}

/** The facts of a feature file the seed carries to its post's media. */
export interface FeatureFile {
  id: string;
  width?: number;
  height?: number;
  durationSec?: number;
  mime?: string;
  /** Oxy's stamp on the file's ladder, once its first rung is stored. */
  hlsReadyAt?: string;
}

/**
 * The name a rebuilt feature is stored under. It states what the file is made of (the source, and each
 * extra track with its file, stream and offset), so a run that finds a file of this name in the library
 * is looking at the very file it would make, and a changed definition is a new name.
 */
export function stagedFeatureName(film: CatalogFilmDefinition): string {
  const made = JSON.stringify({
    source: film.download.url,
    tracks: (film.audioTracks ?? []).map((track) =>
      isExtraAudio(track)
        ? [track.language, track.url, track.stream ?? 0, track.offsetSec ?? 0]
        : [track.language],
    ),
  });
  return `${film.slug}-feature-${createHash('sha256').update(made).digest('hex').slice(0, 12)}.mp4`;
}

/** The newest active file of the library with `name`: the feature an earlier run stored and has not named yet. */
export function stagedFeatureId(
  library: readonly StagedCandidate[],
  name: string,
): string | undefined {
  return library
    .filter((file) => file.originalName === name && file.status === 'active')
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0]?.id;
}

/**
 * Whether a ladder is the one a feature of `height` pixels needs: finished (its master is the whole
 * one and every playlist it lists answers) and carrying a rendition as tall as the file. Oxy swallows a
 * rendition that fails to encode, so a finished ladder that lacks the top rung would play, but at a
 * lower resolution than the file was made for. A master that cannot be read from here (a limited
 * file's 451) lists no heights and is judged by its being finished.
 */
export function ladderReady(state: LadderState, height: number | undefined): boolean {
  if (!state.finished) return false;
  if (!height || state.heights.length === 0) return true;
  return Math.max(...state.heights) >= height;
}

/** What {@link awaitLadder} reads and waits with (replaced in tests). */
export interface LadderWait {
  /**
   * What Oxy holds of the file now: the address of its master playlist (null while Oxy has not stamped its
   * first rung) and its height (unknown until Oxy has probed the file, which it does before the first rung).
   */
  read(): Promise<{ hlsUrl: string | null; height?: number }>;
  inspect(hlsUrl: string): Promise<LadderState>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/**
 * Waits until the ladder of the file is ready ({@link ladderReady}, for the height Oxy reports, else the
 * `height` the caller knows), or until `deadline` (a time from `now()`): the answer is whether it is, and
 * the last heights seen. A look that fails to run counts as not ready and is repeated.
 */
export async function awaitLadder(
  wait: LadderWait,
  {
    height,
    deadline,
    intervalMs,
  }: { height: number | undefined; deadline: number; intervalMs: number },
  report: (line: string) => void = () => undefined,
): Promise<{ ready: boolean; heights: number[] }> {
  let heights: number[] = [];
  for (;;) {
    const facts = await wait.read().catch(() => ({ hlsUrl: null }) as const);
    const state = facts.hlsUrl
      ? await wait.inspect(facts.hlsUrl).catch(() => ({ finished: false, heights: [] }))
      : { finished: false, heights: [] };
    if (state.heights.length > 0) heights = state.heights;
    report(
      !facts.hlsUrl
        ? 'ladder: no rung stored yet'
        : `ladder: ${state.finished ? 'whole' : 'partial'}, renditions ${state.heights.join(', ') || 'unknown'}`,
    );
    if (ladderReady(state, ('height' in facts ? facts.height : undefined) ?? height)) {
      return { ready: true, heights };
    }
    if (wait.now() + intervalMs >= deadline) return { ready: false, heights };
    await wait.sleep(intervalMs);
  }
}

/**
 * The feature's media item as the post lists it once it names `feature` in place of `old`: the old
 * item's alt text and the like stay, its geometry, length and stamp are the new file's. The old item's
 * `hlsReadyAt` belongs to the old file's ladder and is never carried over: the new file's own (the
 * stamp the resolver builds the stream's address from) takes its place, so the page streams the new
 * file the moment the swap is written, with no wait for the media refresh.
 */
export function replacedFeatureMedia(old: MediaItem, feature: FeatureFile): MediaItem {
  const { hlsReadyAt: _old, ...kept } = old;
  return {
    ...kept,
    id: feature.id,
    ...(feature.width && feature.height ? { width: feature.width, height: feature.height } : {}),
    ...(feature.durationSec ? { durationSec: feature.durationSec } : {}),
    ...(feature.mime ? { mime: feature.mime } : {}),
    ...(feature.hlsReadyAt ? { hlsReadyAt: feature.hlsReadyAt } : {}),
  };
}
