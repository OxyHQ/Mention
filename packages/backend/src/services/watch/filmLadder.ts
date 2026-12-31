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
 *   - that master is a master playlist that lists at least one rendition, and
 *   - every rendition it lists answers (a ladder that names a playlist the CDN does not have is not one).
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

/** The renditions a master playlist lists, resolved against the master's own address (RFC 8216 §4.3.4.2). */
export function masterRenditions(master: string, masterUrl: string): string[] | null {
  const lines = master.split(/\r?\n/).map((line) => line.trim());
  if (lines[0] !== '#EXTM3U') return null;
  const renditions: string[] = [];
  lines.forEach((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF')) return;
    const uri = lines.slice(index + 1).find((next) => next.length > 0 && !next.startsWith('#'));
    if (uri) renditions.push(new URL(uri, masterUrl).toString());
  });
  return renditions.length > 0 ? renditions : null;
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

/** One check, uncached: see the file's comment. Throws when the CDN could not be asked. */
async function ladderFinished(hlsUrl: string, fetchImpl: FetchLike): Promise<boolean> {
  const master = await request(fetchImpl, hlsUrl, 'GET');
  if (!master.ok) return false;
  if (PARTIAL_MASTER_FILE.test(new URL(master.url).pathname)) return false;
  const renditions = masterRenditions(await master.text(), master.url);
  if (!renditions) return false;
  const answers = await Promise.all(renditions.map((url) => request(fetchImpl, url, 'HEAD')));
  return answers.every((answer) => answer.ok);
}

/**
 * Whether the ladder behind `hlsUrl` is finished ({@link ladderFinished}), remembered as the file's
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
  const check = ladderFinished(hlsUrl, fetchImpl)
    .catch(() => ladderFinished(hlsUrl, fetchImpl))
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
