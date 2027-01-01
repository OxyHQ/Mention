/**
 * The offline seed list of the remote sitemap (`seoSitemap.ts`): accounts and posts
 * somebody knows already earn search traffic (the URLs Search Console still lists
 * from the old domain, say), handed over once and remembered for the builds that
 * follow.
 *
 * A seed is only a name. It picks who is looked at first; it decides nothing: every
 * seeded account and post goes through the very same checks as any other candidate
 * (opt-outs, sensitive and adult content, thin pages, Ethos, public and published),
 * and counts against the same cap. A seed that fails one is left out, silently.
 *
 * Nothing here is configuration: the list is a file given to
 * `scripts/buildSitemaps.ts --remote-seed=<file>`, kept in the sitemap cache, and
 * read by every later build.
 */

import { createCache } from '../../utils/cache';

/** Seeds kept, of each kind: a list past this is not a seed list. */
export const REMOTE_SEED_LIMIT = 2_000;
/** Kept a year, not the sitemaps' week: a seed list outlives many builds. */
const SEEDS_TTL_SECONDS = 400 * 24 * 60 * 60;
const SEEDS_KEY = 'seo:sitemap:v5:remote-seeds';

const seedCache = createCache({ name: 'seoRemoteSitemapSeeds', ttlSeconds: SEEDS_TTL_SECONDS });

export interface RemoteSitemapSeeds {
  /** Remote accounts' handles, `user@host`, lowercase. */
  handles: string[];
  /** Post ids. */
  postIds: string[];
}

/** A handle that names an account on another server: `user@host`. */
const REMOTE_HANDLE = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/;
/**
 * What a post id may be spelled with. Its shape is not asked: whether a post has this id
 * is the database's answer, and a token that names none simply matches nothing.
 */
const POST_ID = /^[A-Za-z0-9_-]{8,64}$/;

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The handle or the post id a line of a seed file names, or nothing. */
function seedOfLine(line: string): { handle: string } | { postId: string } | undefined {
  const token = line.trim().split(/[\s,]/)[0] ?? '';
  if (!token || token.startsWith('#')) return undefined;

  let path = token;
  if (/^https?:\/\//i.test(token)) {
    try {
      path = new URL(token).pathname;
    } catch {
      return undefined;
    }
  }
  const segments = path.split('/').filter(Boolean);
  const first = decoded(segments[0] ?? '');
  // `/@user@host`, `/@user%40host`, `/%40user%40host`: only the profile's own page.
  if (first.startsWith('@')) {
    const handle = first.slice(1).toLowerCase();
    return REMOTE_HANDLE.test(handle) ? { handle } : undefined;
  }
  // `/p/<id>`: only a post's own page.
  if (first === 'p' && segments.length === 2) {
    return POST_ID.test(segments[1]) ? { postId: segments[1] } : undefined;
  }
  // A bare handle or id.
  if (segments.length === 1 && !/^https?:\/\//i.test(token)) {
    const bare = decoded(first).replace(/^@/, '');
    if (REMOTE_HANDLE.test(bare.toLowerCase())) return { handle: bare.toLowerCase() };
    if (POST_ID.test(bare)) return { postId: bare };
  }
  return undefined;
}

/**
 * The seeds a file holds, one per line: a remote handle (`@user@host`, `user@host`),
 * a profile or post URL on any host (`https://mention.earth/@user%40host`,
 * `/p/<id>`), or a bare post id. A line that names neither, a comment (`#`) and a
 * repeat are skipped; a CSV's first cell is the line's.
 */
export function parseRemoteSitemapSeeds(text: string): RemoteSitemapSeeds {
  const handles = new Set<string>();
  const postIds = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const seed = seedOfLine(line);
    if (!seed) continue;
    if ('handle' in seed) handles.add(seed.handle);
    else postIds.add(seed.postId);
  }
  return {
    handles: [...handles].slice(0, REMOTE_SEED_LIMIT),
    postIds: [...postIds].slice(0, REMOTE_SEED_LIMIT),
  };
}

/** Remember the seed list; the builds that follow read it. An empty list clears it. */
export async function saveRemoteSitemapSeeds(seeds: RemoteSitemapSeeds): Promise<void> {
  await seedCache.set(SEEDS_KEY, seeds);
}

/** The seed list, or none. */
export async function readRemoteSitemapSeeds(): Promise<RemoteSitemapSeeds> {
  const seeds = await seedCache.get<RemoteSitemapSeeds>(SEEDS_KEY);
  return { handles: seeds?.handles ?? [], postIds: seeds?.postIds ?? [] };
}
