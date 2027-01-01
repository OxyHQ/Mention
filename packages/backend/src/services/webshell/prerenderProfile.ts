/**
 * The first frame of a public profile page (see `prerender.ts` for the post's,
 * and for how the app hands over from it).
 *
 * A profile is painted in its OWNER's colour, with their banner. The frame is
 * painted the same way, or the handover would change colour under the reader:
 * - the colour is the owner's `color` as the app resolves it (`resolveProfileColor`:
 *   a named Bloom preset), painted with that preset's light and dark tokens from
 *   the release's own `profile-palettes.json` (written at build time by
 *   `frontend/scripts/web-theme-prepaint.mjs` from Bloom's prepaint palettes);
 * - the banner is the profile design's `profileHeaderImage`, at the URL the app
 *   requests, cropped the way the app's cover crops it; with a dark banner
 *   (`profileHeaderImageDark`) the frame carries both and the CSS shows the one
 *   the document's scheme picks, by the rule that picks the palette.
 * A profile whose colour is a free seed (`#rrggbb`, computed by Bloom's colour
 * engine at run time) or whose palette the release does not list gets no frame.
 *
 * Layout: the app's mobile profile, measured on the live app at 412 px
 * (2026-11-28) — a 170 px cover (a 309 px box centred in it), an 82 px avatar at
 * (20, 129), the name at 24 px bold at y 235, the handle, two rows of counts,
 * the link chips, the join date, the tab strip at y 436.
 */
import { type PageLanguage, renderSiteFooter } from './publicPageLinks';
import { escapeHtml } from './webShellRenderer';
import {
  PRERENDER_ELEMENT_ID,
  type PrerenderListPost,
  avatarUrl,
  renderPostList,
  renderTimelineRows,
  TIMELINE_STYLE,
  richText,
} from './prerender';

/** One preset's tokens, per mode: what the frame paints with. */
export type PaletteTokens = Record<string, string>;
export interface ProfilePalette {
  light: PaletteTokens;
  dark: PaletteTokens;
}
export type ProfilePalettes = Record<string, ProfilePalette>;

/** What a profile's first frame shows. Public profile data only. */
export interface PrerenderProfile {
  name: string;
  handle: string;
  avatar?: string;
  banner?: string;
  /** The banner dark mode shows, when the owner set one: the light `banner` serves both schemes without it. */
  bannerDark?: string;
  bio: string;
  counts: {
    following?: number;
    followers?: number;
    posts?: number;
    reposts?: number;
    replies?: number;
    ethos?: number;
  };
  links: { url: string; title: string; favicon?: string }[];
  joined?: string;
  /** The Bloom preset the profile is painted in, or none (the reader's theme). */
  preset?: string;
}

/** The Oxy profile fields the frame reads. */
export interface ProfileFrameSource {
  username?: string;
  name?: { displayName?: string };
  avatar?: string | null;
  bio?: string;
  description?: string;
  color?: string;
  createdAt?: string;
  links?: string[];
  linksMetadata?: { url?: string; title?: string; faviconUrl?: string }[];
  ethosTotal?: number;
  _count?: { followers?: number; following?: number };
}

/**
 * The preset `resolveProfileColor` (Bloom) names for a stored colour, when it
 * is a named preset: lowercased, `amber` read as `yellow`. A seed or anything
 * unknown is no preset.
 */
export function profilePreset(color: string | undefined, palettes: ProfilePalettes): string | null {
  if (!color) return null;
  const normalized = color.trim().toLowerCase();
  const name = normalized === 'amber' ? 'yellow' : normalized;
  return Object.hasOwn(palettes, name) ? name : null;
}

/** A banner URL at the frame's 640 px rung (an address without a variant stays as it is). */
function coverRung(banner: string | undefined): string | undefined {
  return banner?.includes('variant=') ? banner.replace(/variant=[^&]+/, 'variant=w640') : banner;
}

/** The frame's data for a profile, or null when the frame could not match the app. */
export function prerenderProfile(
  profile: ProfileFrameSource,
  design: {
    banner?: string;
    bannerDark?: string;
    posts?: number;
    reposts?: number;
    replies?: number;
  },
  palettes: ProfilePalettes | undefined,
): PrerenderProfile | null {
  if (!profile.username) return null;
  // A colour the release cannot paint: no frame, rather than the wrong colour.
  let preset: string | undefined;
  if (profile.color) {
    const named = palettes ? profilePreset(profile.color, palettes) : null;
    if (!named) return null;
    preset = named;
  }
  const metadata = new Map(
    (profile.linksMetadata ?? []).flatMap((entry) => (entry.url ? [[entry.url, entry]] : [])),
  );
  return {
    name: profile.name?.displayName?.trim() || `@${profile.username}`,
    handle: profile.username,
    avatar: avatarUrl(profile.avatar, 'thumb'),
    // The frame's cover at the 640 px rung: on a phone's first paint it is the
    // page's LCP, and the app's 1280 px rendition (2.5x the bytes) arrives
    // behind it — the handover waits for it (`frontend/lib/prerender.ts`).
    banner: coverRung(design.banner),
    ...(design.bannerDark ? { bannerDark: coverRung(design.bannerDark) } : {}),
    bio: (profile.bio || profile.description || '').trim(),
    counts: {
      following: profile._count?.following,
      followers: profile._count?.followers,
      posts: design.posts,
      reposts: design.reposts,
      replies: design.replies,
      ethos: profile.ethosTotal,
    },
    links: (profile.links ?? [])
      .filter((url) => /^https?:\/\//i.test(url))
      .map((url) => {
        const meta = metadata.get(url);
        return {
          url,
          // The app's pill label: the owner's title, else the bare address
          // (`frontend/utils/prettifyUrl.ts`, the same two replacements).
          title: meta?.title?.trim() || url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''),
          ...(meta?.faviconUrl && /^https:\/\//.test(meta.faviconUrl)
            ? { favicon: meta.faviconUrl }
            : {}),
        };
      }),
    joined: profile.createdAt,
    ...(preset ? { preset } : {}),
  };
}

/** One of the header's figures as the app draws it: its label over its value. */
function stat(value: number | string | undefined, label: string): string {
  const display =
    typeof value === 'string'
      ? escapeHtml(value)
      : typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? value
        : '—';
  return `<span class="mp-stat"><span>${label}</span><b>${display}</b></span>`;
}

/** The tabs the app's strip shows, in its order. */
const TABS = ['Posts', 'Replies', 'Watch', 'Clips', 'Media', 'Reposts', 'Mentions', 'Feeds'];

/**
 * The profile's first frame: its posts under the tab strip as the app's rows (`posts`, the pinned one first), then, listed, the ones
 * the app draws in another shape and every one after them (`more`), for a reader without JavaScript and a crawler.
 */
export function renderPrerenderProfile(
  page: PrerenderProfile,
  profilePath: string,
  posts: readonly PrerenderListPost[] = [],
  more: readonly PrerenderListPost[] = [],
  language: PageLanguage = 'en',
): string {
  // Both banners are in the page when there are two, and the CSS shows one (`profileFrameCss`). Lazy, so the
  // one the scheme hides is never fetched; the one it shows is the page's preloaded LCP image (`lcpPreloadHtml`).
  const cover = page.bannerDark
    ? `<div class="mp-cover">${
        page.banner
          ? `<img class="mp-cover-light" src="${escapeHtml(page.banner)}" alt="" loading="lazy" decoding="async">`
          : ''
      }<img class="mp-cover-dark" src="${escapeHtml(page.bannerDark)}" alt="" loading="lazy" decoding="async"></div>`
    : page.banner
      ? `<div class="mp-cover"><img src="${escapeHtml(page.banner)}" alt="" fetchpriority="high" loading="eager" decoding="async"></div>`
      : '<div class="mp-cover mp-cover-empty"></div>';
  const avatar = page.avatar
    ? `<img class="mp-pf-avatar" src="${escapeHtml(page.avatar)}" width="82" height="82" alt="${escapeHtml(page.name)}">`
    : '<span class="mp-pf-avatar"></span>';
  const links = page.links
    .map(
      (link) =>
        `<a class="mp-button mp-chip" href="${escapeHtml(link.url)}" rel="nofollow ugc noopener me" target="_blank">` +
        (link.favicon
          ? `<img src="${escapeHtml(link.favicon)}" width="16" height="16" alt="">`
          : '') +
        `${escapeHtml(link.title)} &#8599;</a>`,
    )
    .join('');
  const joinedTimestamp = page.joined ? Date.parse(page.joined) : NaN;
  const joined = Number.isFinite(joinedTimestamp)
    ? String(new Date(joinedTimestamp).getUTCFullYear())
    : '—';
  return (
    `<div id="${PRERENDER_ELEMENT_ID}" data-mention-prerender${page.preset ? ` data-palette="${escapeHtml(page.preset)}"` : ''}>` +
    `<header class="mp-pf-bar"><a class="mp-button mp-pf-back" href="/" aria-label="Mention">&#8592;</a></header>` +
    `<main class="mp-pf"><section class="mp-pf-hero">${cover}${avatar}</section>` +
    `<div class="mp-pf-body">` +
    `<h1 class="mp-pf-name"><a href="${escapeHtml(profilePath)}">${escapeHtml(page.name)}</a></h1>` +
    `<div class="mp-pf-handle">@${escapeHtml(page.handle)}</div>` +
    (page.bio ? `<p class="mp-pf-bio">${richText(page.bio)}</p>` : '') +
    (links ? `<div class="mp-chips">${links}</div>` : '') +
    `<p class="mp-stats">${stat(page.counts.followers, 'Followers')}${stat(page.counts.following, 'Following')}${stat(page.counts.posts, 'Posts')}${stat(page.counts.replies, 'Replies')}${stat(page.counts.reposts, 'Reposts')}</p>` +
    `<p class="mp-stats">${stat(page.counts.ethos, 'Ethos')}${stat(joined, 'Joined')}</p>` +
    `</div>` +
    `<nav class="mp-tabs" aria-label="Profile">${TABS.map((tab, index) => `<span${index === 0 ? ' class="mp-tab-on"' : ''}>${tab}</span>`).join('')}</nav>` +
    `<section class="mp-timeline" aria-label="Posts">${renderTimelineRows(posts)}</section>` +
    renderPostList(more, 'More posts') +
    renderSiteFooter(language) +
    `</main></div>`
  );
}

/** The tokens of one mode as CSS declarations, for the frame's own scope. */
function declarations(tokens: PaletteTokens): string {
  return Object.entries(tokens)
    .filter(([name, value]) => /^--[a-z0-9-]+$/.test(name) && /^[a-z0-9 (),.%#-]+$/i.test(value))
    .map(([name, value]) => `${name}:${value}`)
    .join(';');
}

/**
 * The profile frame's style: its layout, and — for a profile with a preset —
 * that preset's tokens on the frame itself, light by default, dark where the
 * document is dark (the prepaint's `data-bloom-theme-mode`, or the OS when no
 * script ran).
 */
export function profileFrameCss(palette: ProfilePalette | undefined): string {
  const L = `#${PRERENDER_ELEMENT_ID}`;
  const tokens = palette
    ? `${L}{${declarations(palette.light)}}` +
      `@media (prefers-color-scheme:dark){:root:not([data-bloom-theme-mode="light"]) ${L}{${declarations(palette.dark)}}}` +
      `:root[data-bloom-theme-mode="dark"] ${L}{${declarations(palette.dark)}}`
    : '';
  return (
    tokens +
    `${L} .mp-pf-bar{position:absolute;top:0;left:0;right:0;height:60px;padding:10px;box-sizing:border-box;z-index:1}` +
    // Bloom's one Button base (the owner's rule, 2026-12-13), once for every control of the frame: the neutral glass, a capsule veiled in
    // the page's background over what is behind, its light hairline; a control sets only its size.
    `${L} .mp-button{display:inline-flex;align-items:center;justify-content:center;gap:4px;box-sizing:border-box;border-radius:9999px;border:1px solid color-mix(in srgb,var(--foreground,#111) 12%,transparent);background:color-mix(in srgb,var(--background,#fff) 72%,transparent);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);color:var(--foreground,#111)}` +
    `${L} .mp-pf-back{width:40px;height:40px;font-size:20px}` +
    `${L} .mp-pf{max-width:600px;margin:0 auto}` +
    `${L} .mp-pf .mp-list{padding:0 16px 48px}` +
    `${L} .mp-pf-hero{position:relative;height:211px}` +
    `${L} .mp-cover{position:relative;height:170px;overflow:hidden;background:var(--muted,#ddd)}` +
    `${L} .mp-cover img{position:absolute;left:0;top:-69.5px;width:100%;height:309px;object-fit:cover}` +
    // A profile with a dark banner draws both covers; the dark scheme (the rule the palette above uses) swaps them.
    `${L} .mp-cover-dark{display:none}` +
    `@media (prefers-color-scheme:dark){:root:not([data-bloom-theme-mode="light"]) ${L} .mp-cover-light{display:none}:root:not([data-bloom-theme-mode="light"]) ${L} .mp-cover-dark{display:block}}` +
    `:root[data-bloom-theme-mode="dark"] ${L} .mp-cover-light{display:none}` +
    `:root[data-bloom-theme-mode="dark"] ${L} .mp-cover-dark{display:block}` +
    `${L} .mp-pf-avatar{position:absolute;left:20px;top:129px;display:block;width:82px;height:82px;border-radius:50%;object-fit:cover;background:var(--muted,#ddd);box-shadow:0 0 0 4px var(--card,#fff)}` +
    `${L} .mp-pf-body{padding:14px 16px 0}` +
    `${L} .mp-pf-name{display:flex;align-items:center;gap:4px;margin:0;font-size:24px;line-height:29px;font-weight:700}` +
    `${L} .mp-pf-handle{margin-top:4px;color:var(--muted-foreground,#666);font-size:15px;line-height:20px}` +
    `${L} .mp-pf-bio{margin:8px 0 0;font-size:15px;line-height:20px;white-space:pre-wrap;overflow-wrap:anywhere}` +
    `${L} .mp-stats{display:flex;flex-wrap:wrap;gap:0 20px;margin:10px 0 0;color:var(--muted-foreground,#666)}` +
    `${L} .mp-stats+.mp-stats{margin-top:8px}` +
    `${L} .mp-stat{display:flex;flex-direction:column;font-size:14px;line-height:18px}` +
    `${L} .mp-stats b{color:var(--foreground,#111);font-size:17px;line-height:21.25px;font-weight:700}` +
    `${L} .mp-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}` +
    `${L} .mp-chip{height:24px;padding:0 10px 0 6px;font-size:14px;line-height:20px;font-weight:500}` +
    `${L} .mp-chip img{border-radius:50%}` +
    `${L} .mp-tabs{display:flex;gap:24px;margin-top:25px;padding:10px 10px 0;height:39px;box-sizing:border-box;border-bottom:1px solid var(--border,#ccc);overflow:hidden;white-space:nowrap;font-size:14px;line-height:20px}` +
    `${L} .mp-tabs>span{padding-bottom:8px}` +
    `${L} .mp-tab-on{color:var(--primary-text,#06c);font-weight:500;box-shadow:inset 0 -3px 0 var(--primary-text,#06c)}` +
    // The posts tab's rows, as the app's Home draws its own (`TIMELINE_STYLE`), the pinned one under its label.
    TIMELINE_STYLE +
    `${L} .mp-row-pin{margin:0;padding:12px 12px 0 60px;color:var(--muted-foreground,#666);font-size:13px;line-height:16px;font-weight:500}` +
    `${L} .mp-row-pinned{padding-top:6px}`
  );
}
