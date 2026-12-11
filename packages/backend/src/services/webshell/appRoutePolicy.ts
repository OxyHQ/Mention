/**
 * What a search engine is told about an apex page the app shell answers.
 *
 * Every apex path that is not a federation endpoint, an asset or one of the web
 * shell's own pages (`/`, `/@…`, `/p/…`, `/hashtag/…`) is answered with
 * the SPA's `index.html` (the shell Worker's `not_found_handling`). Before this,
 * every one of those answered `200` with the bare shell: no canonical, no
 * robots, the title "Mention" — `/random-garbage`, `/settings` and `/search?q=`
 * alike. A search engine sees a 200 with no content as a soft 404, and an app
 * screen nobody can read signed out as a duplicate of the homepage.
 *
 * - A path whose first segment no route of the app starts with is a real `404`.
 *   The body is still the shell, so a person who follows a bad link sees the
 *   app's own not-found screen as before.
 * - Every other app route is `noindex` by `X-Robots-Tag`, UNLESS it has a page
 *   the web shell renders with its own content (an SSR frame): `/`, `/explore`,
 *   `/p/<id>`, `/hashtag/<tag>` and `/watch/<id>` (`INDEXED_PATHS`). The rest
 *   (`/videos`, `/watch/<id>`, `/lists`, `/channels`, a signed-in tool, an edit
 *   form, a post's list of reposts …) is an empty shell to a crawler that cannot
 *   run the app: nothing there to index, and each indexed one is a soft 404. Its
 *   in-app `<SEO>` says `noindex` once the app has rendered; the header says it
 *   before. A new route is therefore `noindex` until someone gives it a frame.
 *
 * - The retired channel family is a `404` too: `/c/<handle>` and
 *   `/c/<handle>/about` are gone with no redirect (a channel is a profile laid
 *   out as a publication at `/@<handle>`). Only a channel operator's own pages
 *   under it remain ({@link CHANNEL_OPERATOR_PAGES}).
 *
 * {@link APP_ROUTE_FIRST_SEGMENTS} must list every first segment of the app's
 * routes. `appRoutePolicy.test.ts` derives that set from
 * `packages/frontend/app` and fails when a route is added without it, so a new
 * page cannot start life as a 404.
 */

/**
 * The first path segment of every static app route (`packages/frontend/app`,
 * route groups removed). A profile (`/@user`) is the one dynamic first segment
 * and is matched separately.
 */
export const APP_ROUTE_FIRST_SEGMENTS: ReadonlySet<string> = new Set([
  'activity',
  'c',
  'camera',
  'channels',
  'checkout-playground',
  'communities',
  'community-notes',
  'compose',
  'deck',
  'edit-profile',
  'events',
  'explore',
  'feeds',
  'hashtag',
  'insights',
  'jobs',
  'lanes',
  'lists',
  'live-rooms',
  'memberships',
  'mention',
  'moderation',
  'p',
  'plus',
  'saved',
  'search',
  'settings',
  'starter-packs',
  't',
  'topic-context',
  'trend-graph',
  'video-upload',
  'videos',
  'watch',
  'welcome',
  'write',
  'you',
]);

/**
 * The pages a channel's operators still reach under the retired `/c/<handle>`
 * family: its settings, insights and shop. Every other `/c/…` path is a 404.
 */
export const CHANNEL_OPERATOR_PAGES: ReadonlySet<string> = new Set([
  'settings',
  'insights',
  'shop',
]);

/**
 * The paths whose page the web shell renders with its own content and indexing
 * policy: a first segment, and how many segments the path has. `/watch/<id>`
 * is one: the shell answers it as the post's video page (`videoPage.ts`), with
 * its own canonical and verdict, so no `X-Robots-Tag` may contradict that. Bare
 * `/watch` is not.
 */
const INDEXED_PATHS: ReadonlyMap<string, number> = new Map([
  ['explore', 1],
  ['p', 2],
  ['hashtag', 2],
  ['watch', 2],
]);

export interface AppRoutePolicy {
  /** The status the document is served with: 200, or 404 for a path no route answers. */
  status: 200 | 404;
  /** Whether the response carries `X-Robots-Tag: noindex`. */
  noindex: boolean;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The search policy for an apex document the app shell answers, by its path. */
export function appRoutePolicy(path: string): AppRoutePolicy {
  const segments = path.split('/').filter(Boolean).map(decodeSegment);
  const first = segments[0];
  if (first === undefined) return { status: 200, noindex: false };
  if (first.startsWith('@')) return { status: 200, noindex: false };
  if (!APP_ROUTE_FIRST_SEGMENTS.has(first)) return { status: 404, noindex: true };
  if (first === 'c' && !(segments.length === 3 && CHANNEL_OPERATOR_PAGES.has(segments[2] ?? ''))) {
    return { status: 404, noindex: true };
  }

  return { status: 200, noindex: INDEXED_PATHS.get(first) !== segments.length };
}
