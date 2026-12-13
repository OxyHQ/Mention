import { asc, eq } from 'drizzle-orm';
import type { PostUser } from '@mention/shared-types';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import { starterPackMembers, starterPacks } from '../../db/schema/lists';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { authorSeoPolicy } from './postPageAuthorPolicy';
import { renderLinkList, renderPrerenderPage, richText } from './prerender';
import {
  canonicalProfilePath,
  escapeHtml,
  ogImageForAvatar,
  type OgData,
} from './webShellRenderer';

/** How many members the page names (its first frame, its JSON-LD); the app shows the rest. */
const MEMBERS_SHOWN = 50;
/** Fewer resolvable members than this is a thin page: shown, never indexed. */
export const STARTER_PACK_MIN_INDEXED_MEMBERS = 3;
const DESCRIPTION_LENGTH = 200;

/** A starter pack's public page: its head and its first frame. */
export interface StarterPackPage {
  og: OgData;
  /** The first frame's content (also the page's `<noscript>`). */
  content: string;
}

function nameOf(user: PostUser): string {
  return user.name?.displayName?.trim() || user.username || 'Someone';
}

function profilePath(user: PostUser): string | undefined {
  return user.username ? canonicalProfilePath(user) : undefined;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > DESCRIPTION_LENGTH
    ? `${flat.slice(0, DESCRIPTION_LENGTH - 1).trimEnd()}…`
    : flat;
}

/**
 * The page of `/starter-packs/<id>`, or `null` when no pack has that id (a real 404).
 *
 * Indexed when it is Mention's own pack (one mirrored from another network is that
 * network's page, shown here `noindex,follow`), names at least
 * {@link STARTER_PACK_MIN_INDEXED_MEMBERS} accounts, and its owner may be indexed
 * (`authorSeoPolicy`: public on Mention and on Oxy, not opted out, not adult). The
 * sitemap lists the packs the first two rules admit (`seoSitemap.ts`), and this page
 * applies the third.
 */
export async function loadStarterPackPage(id: string): Promise<StarterPackPage | null> {
  const db = getDb();
  const [pack] = await db.select().from(starterPacks).where(eq(starterPacks.id, id)).limit(1);
  if (!pack) return null;

  const memberRows = await db
    .select({ oxyUserId: starterPackMembers.oxyUserId })
    .from(starterPackMembers)
    .where(eq(starterPackMembers.packId, pack.id))
    .orderBy(asc(starterPackMembers.position));
  const memberIds = memberRows.map((row) => row.oxyUserId);
  const shownIds = memberIds.slice(0, MEMBERS_SHOWN);
  const [users, owner] = await Promise.all([
    resolveKnownUsers([pack.ownerOxyUserId, ...shownIds]),
    authorSeoPolicy(pack.ownerOxyUserId),
  ]);
  const creator = owner.visible ? users.get(pack.ownerOxyUserId) : undefined;
  const members = shownIds.flatMap((memberId) => users.get(memberId) ?? []);

  const brand = config.deployment?.branding.name ?? 'Mention';
  const url = `${config.web.origin}/starter-packs/${encodeURIComponent(pack.id)}`;
  const by = creator ? ` by ${nameOf(creator)}` : '';
  const count = memberIds.length;
  const description = clip(
    pack.description?.trim() ||
      `A starter pack of ${count} ${count === 1 ? 'account' : 'accounts'} to follow${by} on ${brand}.`,
  );
  const indexed =
    !pack.sourceNetwork &&
    members.length >= STARTER_PACK_MIN_INDEXED_MEMBERS &&
    owner.visible &&
    owner.indexable;

  const memberLinks = members.flatMap((user) => {
    const path = profilePath(user);
    return path ? [{ user, path }] : [];
  });
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: pack.name,
    description,
    url,
    ...(pack.createdAt ? { dateCreated: new Date(pack.createdAt).toISOString() } : {}),
    ...(pack.updatedAt ? { dateModified: new Date(pack.updatedAt).toISOString() } : {}),
    ...(creator && profilePath(creator)
      ? {
          author: {
            '@type': 'Person',
            name: nameOf(creator),
            url: `${config.web.origin}${profilePath(creator)}`,
          },
        }
      : {}),
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: count,
      itemListElement: memberLinks.map(({ user, path }, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: nameOf(user),
        url: `${config.web.origin}${path}`,
      })),
    },
  };

  const creatorLine =
    creator && profilePath(creator)
      ? `<div class="mp-handle">Starter pack by <a href="${escapeHtml(profilePath(creator) ?? '')}">${escapeHtml(nameOf(creator))}</a></div>`
      : '<div class="mp-handle">Starter pack</div>';
  const content =
    `<h1 class="mp-title">${escapeHtml(pack.name)}</h1>` +
    creatorLine +
    (pack.description?.trim() ? `<p class="mp-lead">${richText(pack.description)}</p>` : '') +
    renderLinkList(
      memberLinks.map(({ user, path }) => ({
        href: path,
        label: user.username ? `${nameOf(user)} (@${user.username})` : nameOf(user),
      })),
      `${count} ${count === 1 ? 'account' : 'accounts'}`,
    );

  const image = creator ? ogImageForAvatar(creator.avatar) : undefined;
  return {
    og: {
      title: `${pack.name}${by} · Starter pack on ${brand}`,
      description,
      url,
      type: 'website',
      ...(image ? { image, imageAlt: nameOf(creator as PostUser) } : {}),
      robots: indexed ? 'index,follow' : 'noindex,follow',
      jsonLd,
    },
    content,
  };
}

/** The first frame of a starter pack's page. */
export function starterPackFrame(page: StarterPackPage): { html: string; noscript: string } {
  return { html: renderPrerenderPage(page.content), noscript: page.content };
}
