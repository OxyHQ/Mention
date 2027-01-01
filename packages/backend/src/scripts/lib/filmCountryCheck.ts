/**
 * How a country-limited film's addresses answer a reader in a given country (docs/film-catalog.md
 * "Checking a limit from outside"). Pure apart from the `fetch` it is handed, so the rules are tested.
 *
 * A limited film names its addresses (artwork, title logos, cards, preview, stream, subtitles) only to a
 * reader inside its countries, so they are read from the film's API answer there (`filmAddresses`) and
 * probed from anywhere (`probeAddress`). Each address is followed hop by hop, never silently: Oxy's CDN
 * answers `/<file id>` with a redirect to the content-addressed object, and the limit lives on that
 * object, so a check that stops at the first answer proves nothing. Every HLS playlist is followed to its
 * first playlist or segment for the same reason.
 *
 * Nothing here spoofs a country or answers a challenge: a reader Cloudflare challenges is reported as
 * `challenged` (no verdict), never passed.
 */

import type { CatalogFilmDetail, FilmImage, FilmVideo } from '@mention/shared-types';

/** One thing a film names to a reader: what it is, and its address. */
export interface FilmAddress {
  label: string;
  url: string;
}

const image = (label: string, item: FilmImage | undefined): FilmAddress[] =>
  item
    ? [
        { label, url: item.url },
        ...(item.thumbUrl && item.thumbUrl !== item.url
          ? [{ label: `${label} (card rendition)`, url: item.thumbUrl }]
          : []),
      ]
    : [];

const video = (label: string, item: FilmVideo | undefined): FilmAddress[] =>
  item
    ? [
        { label, url: item.url },
        ...(item.hlsUrl && item.hlsUrl !== item.url
          ? [{ label: `${label} (HLS)`, url: item.hlsUrl }]
          : []),
        ...(item.posterUrl ? [{ label: `${label} poster`, url: item.posterUrl }] : []),
      ]
    : [];

/**
 * Every address a film's API answer names to the reader it is answered to, each once: its artwork, each
 * title logo (every language), its card art, the backdrop pool, its preview, its stream and the subtitle
 * tracks Mention serves. The film's own page (`url`) is not one of them: it is Mention's, and
 * {@link siteAddresses} names it with its share image.
 */
export function filmAddresses(film: CatalogFilmDetail): FilmAddress[] {
  const all = [
    ...image('poster', film.poster),
    ...image('backdrop', film.backdrop),
    ...image('title logo', film.titleLogo),
    ...(film.titleLogos ?? []).flatMap((logo, index) =>
      image(`title logo ${logo.language} #${index + 1}`, logo.image),
    ),
    ...(film.backdrops ?? []).flatMap((variant) => image(`backdrop ${variant.key}`, variant.image)),
    ...image('card (landscape)', film.cardLandscape),
    ...image('card (portrait)', film.cardPortrait),
    ...video('preview', film.trailer),
    ...video('feature', film.video),
    ...(film.subtitles ?? []).map((track) => ({
      label: `subtitles ${track.language}`,
      url: track.url,
    })),
  ];
  const seen = new Set<string>();
  return all.filter(({ url }) => (seen.has(url) ? false : (seen.add(url), true)));
}

/** Mention's own surfaces for a film: its page and its share image (`og:image` of the page). */
export function siteAddresses(site: string, filmId: string): FilmAddress[] {
  const base = site.replace(/\/+$/, '');
  return [
    { label: 'film page', url: `${base}/watch/${filmId}` },
    { label: 'share image', url: `${base}/watch/${filmId}/share.jpg` },
  ];
}

/** What one hop of an address answered. */
export interface Hop {
  url: string;
  status: number;
  cacheControl?: string;
  /** Where a redirect points, resolved against this hop's address. */
  location?: string;
  /** Cloudflare answered with a challenge, not with the address's own answer. */
  challenged?: boolean;
}

/** An address and every hop it took to answer. */
export interface Probe {
  label: string;
  url: string;
  hops: Hop[];
}

export type FetchLike = (
  url: string,
  init: { redirect: 'manual'; headers?: Record<string, string> },
) => Promise<Response>;

const MAX_HOPS = 6;
/** A playlist is followed this many levels down (master → rendition → segment). */
const PLAYLIST_DEPTH = 2;

const isRedirect = (status: number): boolean => [301, 302, 303, 307, 308].includes(status);

/** Follows one address hop by hop, recording each answer; the last hop is the address's answer. */
export async function probeAddress(
  get: FetchLike,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ hops: Hop[]; body: string | null }> {
  const hops: Hop[] = [];
  let current = url;
  for (let index = 0; index < MAX_HOPS; index += 1) {
    const response = await get(current, { redirect: 'manual', headers });
    const location = response.headers.get('location');
    hops.push({
      url: current,
      status: response.status,
      ...(response.headers.get('cache-control')
        ? { cacheControl: response.headers.get('cache-control') as string }
        : {}),
      ...(location ? { location: new URL(location, current).toString() } : {}),
      ...(response.headers.get('cf-mitigated') === 'challenge' ? { challenged: true } : {}),
    });
    if (isRedirect(response.status) && location) {
      await response.body?.cancel();
      current = new URL(location, current).toString();
      continue;
    }
    const playlist =
      response.ok && /\.m3u8(?:$|\?)/.test(new URL(current).pathname + new URL(current).search);
    const body = playlist ? await response.text() : null;
    if (!playlist) await response.body?.cancel();
    return { hops, body };
  }
  return { hops, body: null };
}

/** The first entry of an HLS playlist (its first rendition, or its first segment), resolved. */
export function firstPlaylistEntry(playlist: string, base: string): string | null {
  const line = playlist
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item !== '' && !item.startsWith('#'));
  return line ? new URL(line, base).toString() : null;
}

/** Probes each address, and what an HLS playlist points to first, to its last hop. */
export async function probeAll(
  get: FetchLike,
  addresses: readonly FilmAddress[],
  headers: Record<string, string> = {},
): Promise<Probe[]> {
  const probes: Probe[] = [];
  for (const { label, url } of addresses) {
    let next: { label: string; url: string } | null = { label, url };
    for (let depth = 0; next && depth <= PLAYLIST_DEPTH; depth += 1) {
      const { hops, body } = await probeAddress(get, next.url, headers);
      probes.push({ label: next.label, url: next.url, hops });
      const last = hops[hops.length - 1];
      const entry: string | null = body && last ? firstPlaylistEntry(body, last.url) : null;
      next = entry
        ? { label: `${label} → ${new URL(entry).pathname.split('/').pop()}`, url: entry }
        : null;
    }
  }
  return probes;
}

/** What a reader in the film's country, or outside it, must be answered. */
export type Expectation = 'allowed' | 'blocked';

export interface Verdict {
  ok: boolean;
  /** Addresses answered otherwise than expected. */
  failures: { label: string; url: string; status: number }[];
  /** Addresses Cloudflare challenged: no answer of their own, so no verdict. */
  inconclusive: { label: string; url: string }[];
}

/**
 * Whether every address answered as `expect` says. `blocked`: the last hop of each is `451`, the answer
 * Oxy's CDN and Mention's own surfaces give a reader outside the film's countries (`allowed`: a 2xx).
 * A redirect hop on the way is judged by where it ends, never by itself.
 */
export function verdict(probes: readonly Probe[], expect: Expectation): Verdict {
  const failures: Verdict['failures'] = [];
  const inconclusive: Verdict['inconclusive'] = [];
  for (const { label, url, hops } of probes) {
    const last = hops[hops.length - 1];
    if (!last) {
      failures.push({ label, url, status: 0 });
    } else if (last.challenged) {
      inconclusive.push({ label, url });
    } else if (
      expect === 'blocked' ? last.status !== 451 : last.status < 200 || last.status > 299
    ) {
      failures.push({ label, url, status: last.status });
    }
  }
  return { ok: failures.length === 0 && inconclusive.length === 0, failures, inconclusive };
}

/** A hop as one line: `302 → …`, `451 (private, no-store)`. */
export function describeHop(hop: Hop): string {
  const cache = hop.cacheControl ? ` (${hop.cacheControl})` : '';
  return hop.challenged
    ? `${hop.status} Cloudflare challenge (not answered)`
    : hop.location
      ? `${hop.status}${cache} → ${hop.location}`
      : `${hop.status}${cache}`;
}

/** Where a request from here leaves the network, as Cloudflare sees it: country and data centre, never the address. */
export async function vantage(get: FetchLike): Promise<{ country: string; colo: string }> {
  const response = await get('https://cloudflare.com/cdn-cgi/trace', { redirect: 'manual' });
  const text = await response.text();
  const field = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1]?.trim() ?? '?';
  return { country: field('loc'), colo: field('colo') };
}
