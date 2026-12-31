/**
 * Whether a catalog film's HLS ladder is FINISHED, read from the address Mention hands out.
 *
 * Oxy publishes a video's first ladder rung by rung (oxy#2639): the smallest rendition is stamped
 * (`hlsReadyAt`) and plays as soon as it is stored, under a PARTIAL master (`hls_master_<rung>.m3u8`,
 * listing only the rungs stored so far); the whole master (`hls_master.m3u8`) is stored last, once every
 * rung is. The stamp therefore says "plays", never "has its renditions", and Oxy's asset metadata carries
 * nothing that tells the two apart. A catalog film is shown only with its whole ladder (a 145-minute
 * film at its smallest rung alone is a worse film than none, and its other rungs arrive an hour later),
 * so the catalog asks the CDN: the stamped address (`video.hlsUrl`) is fetched as a player would, and the
 * ladder counts as finished when
 *   - the address resolves to a master that is not a partial one (the file it lands on is not
 *     `hls_master_<rung>.m3u8`),
 *   - that master is a master playlist that lists at least one video rendition, and
 *   - every rendition it lists (video, and a dub's audio) answers (a ladder that names a playlist the CDN does not have is not one).
 *
 * The answer for an address (it holds the stamp, so a new stamp is a new question) is kept in this
 * process: a finished ladder stays finished, so that is asked once; one that is not is asked again after
 * {@link PENDING_RECHECK_MS}, so the film appears within a minute or two of its last rung. A check that
 * fails to run (the CDN unreachable, a timeout) is "not finished" too, for the same interval, so an
 * outage does not turn every page request into a probe.
 */

/** How long a not-finished answer is believed before the CDN is asked again. */
export const PENDING_RECHECK_MS = 30_000;

/** The longest one request of a check may take. */
const REQUEST_TIMEOUT_MS = 8_000;

/** Addresses whose finished ladder is kept; the catalog is a few dozen films, so this is never reached in practice. */
const MAX_REMEMBERED = 2_000;

/** A partial master's file name: the whole master is `hls_master.m3u8`, the rung it stops at is in the others. */
const PARTIAL_MASTER_FILE = /(?:^|\/)hls_master_[^/]+\.m3u8$/;

export type FetchLike = (
  url: string,
  init?: { method?: string; redirect?: 'follow'; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  url: string;
  status: number;
  text(): Promise<string>;
}>;

interface Verdict {
  finished: boolean;
  /** When a not-finished answer was given (a finished one never expires). */
  at: number;
}

const verdicts = new Map<string, Verdict>();
const inFlight = new Map<string, Promise<boolean>>();

/**
 * The playlists a master lists, resolved against the master's own address (RFC 8216 §4.3.4.2): its video
 * renditions (the line after each `EXT-X-STREAM-INF`) and its alternate renditions (`EXT-X-MEDIA` with a
 * `URI`: a dub's audio). Null when it is not a master or lists no video rendition.
 */
export function masterRenditions(master: string, masterUrl: string): string[] | null {
  const lines = master.split(/\r?\n/).map((line) => line.trim());
  if (lines[0] !== '#EXTM3U') return null;
  const videos: string[] = [];
  const alternates: string[] = [];
  lines.forEach((line, index) => {
    if (line.startsWith('#EXT-X-STREAM-INF')) {
      const uri = lines.slice(index + 1).find((next) => next.length > 0 && !next.startsWith('#'));
      if (uri) videos.push(new URL(uri, masterUrl).toString());
    } else if (line.startsWith('#EXT-X-MEDIA')) {
      const uri = /(?:^|[:,])URI="([^"]+)"/.exec(line)?.[1];
      if (uri) alternates.push(new URL(uri, masterUrl).toString());
    }
  });
  return videos.length > 0 ? [...new Set([...videos, ...alternates])] : null;
}

async function request(
  fetchImpl: FetchLike,
  url: string,
  method: 'GET' | 'HEAD',
): Promise<Awaited<ReturnType<FetchLike>>> {
  return fetchImpl(url, {
    method,
    redirect: 'follow',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * Oxy answers 451 for a file limited to some countries when the asker is elsewhere (docs/film-catalog.md
 * "Geo-blocking"), and the asker here is the backend, not the reader. The file is then there but cannot be
 * read from here: that answer counts as present, and only the file's name (partial master or not) is judged.
 */
const NOT_READABLE_FROM_HERE = 451;

const answers = (response: { ok: boolean; status: number }): boolean =>
  response.ok || response.status === NOT_READABLE_FROM_HERE;

/** What one look at a ladder found: whether it is finished, and the heights of the video renditions its master lists. */
export interface LadderState {
  finished: boolean;
  /** The pixel heights of the master's `RESOLUTION`s; empty when the master could not be read from here. */
  heights: number[];
}

const NOT_FINISHED: LadderState = { finished: false, heights: [] };

/** The pixel heights a master's video renditions declare (`RESOLUTION=1920x1080`: 1080). */
export function masterHeights(master: string): number[] {
  return master.split(/\r?\n/).flatMap((line) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return [];
    const height = /RESOLUTION=\d+x(\d+)/.exec(line)?.[1];
    return height ? [Number(height)] : [];
  });
}

/** One look at a ladder, uncached: see the file's comment. Throws when the CDN could not be asked. */
export async function inspectLadder(hlsUrl: string, fetchImpl: FetchLike): Promise<LadderState> {
  const master = await request(fetchImpl, hlsUrl, 'GET');
  if (!answers(master)) return NOT_FINISHED;
  if (PARTIAL_MASTER_FILE.test(new URL(master.url).pathname)) return NOT_FINISHED;
  if (!master.ok) return { finished: true, heights: [] };
  const text = await master.text();
  const renditions = masterRenditions(text, master.url);
  if (!renditions) return NOT_FINISHED;
  const found = await Promise.all(renditions.map((url) => request(fetchImpl, url, 'HEAD')));
  return { finished: found.every(answers), heights: masterHeights(text) };
}

/**
 * Whether the ladder behind `hlsUrl` is finished ({@link inspectLadder}), remembered as the file's
 * comment says. Never throws: a check that cannot run says "not finished" and is asked again next time.
 */
export function hlsLadderFinished(
  hlsUrl: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
  now = Date.now(),
): Promise<boolean> {
  const known = verdicts.get(hlsUrl);
  if (known && (known.finished || now - known.at < PENDING_RECHECK_MS)) {
    return Promise.resolve(known.finished);
  }
  const running = inFlight.get(hlsUrl);
  if (running) return running;
  // A request that fails to run (a reset, a timeout) is tried once more before the film waits: the check
  // runs once per address, so a blip must not hide a finished film for a recheck interval.
  const check = inspectLadder(hlsUrl, fetchImpl)
    .catch(() => inspectLadder(hlsUrl, fetchImpl))
    .then(({ finished }) => finished)
    .catch(() => false)
    .then((finished) => {
      if (verdicts.size >= MAX_REMEMBERED) verdicts.delete(verdicts.keys().next().value as string);
      verdicts.set(hlsUrl, { finished, at: now });
      return finished;
    })
    .finally(() => inFlight.delete(hlsUrl));
  inFlight.set(hlsUrl, check);
  return check;
}

/** Forgets every answer (tests). */
export function forgetHlsLadderVerdicts(): void {
  verdicts.clear();
  inFlight.clear();
}
