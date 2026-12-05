/**
 * The feed bench (`EXPO_PUBLIC_BLOOM_FIXTURE=feed`): the home feed's posts, and the answers to the
 * cards they carry, from `feed.fixture.json`. Fictional accounts, places, shops and shows; every
 * link on a reserved `.example` host; no pictures, so a row fetches nothing. Deterministic but
 * for the ages (minutes before launch), so the TSX build and the `.bloom` build scroll the same
 * rows in the same order.
 *
 * The posts cycle through `kinds`, so each fling meets every row kind the feed's hot path draws:
 * a quote and a repost (`PostAttachmentNested`), an article, an embeddable video link
 * (`PostAttachmentExternalEmbed`, its poster and consent dialog), a shop item (`CommerceCard`), a
 * Homiio case, a Vibbr event, a Syra show (`PodcastSaveButton`), a community note, a content
 * warning, a restricted post (its notice draws in the post's detail), a link card and a poll. One
 * trending-topics card (`InterstitialShell`) sits on every page.
 *
 * Only the bench's own modules (`feedBench`, `FeedBenchEntry`) and its test read this module, and
 * they are required only behind the inline flag (`benchBoot`), so no other build carries it.
 */
import type {
  CommunityNoteSummary,
  FeedInterstitialSlot,
  HydratedPost,
  PostUser,
  PostVisibility,
} from '@mention/shared-types';
import type { Trend } from '@/interfaces/Trend';
import fixture from './feed.fixture.json';

export type FeedKind =
  | 'text'
  | 'quote'
  | 'article'
  | 'embed'
  | 'commerce'
  | 'homiioCase'
  | 'contentWarning'
  | 'vibbrEvent'
  | 'podcast'
  | 'communityNote'
  | 'repost'
  | 'restricted'
  | 'link'
  | 'poll'
  | 'longText';

export const FEED_KINDS = fixture.kinds as FeedKind[];
export const FEED_POST_COUNT = fixture.postCount;
export const FEED_PAGE_SIZE = fixture.pageSize;

/** A page of the home feed, as `GET /feed/mtn` answers it (`feedService.getMtnFeed`). */
export interface BenchFeedPage {
  items: HydratedPost[];
  slices: [];
  hasMore: boolean;
  nextCursor?: string;
  totalCount: number;
  interstitials: FeedInterstitialSlot[];
}

const CURSOR_PREFIX = 'bench-';
const cards = fixture.cards;

function author(i: number): PostUser {
  const a = fixture.authors[i % fixture.authors.length];
  return {
    id: a.id,
    username: a.username,
    name: { displayName: a.displayName },
    ...(a.verified ? { isVerified: true } : {}),
  } as PostUser;
}

function text(i: number): string {
  return fixture.texts[i % fixture.texts.length] ?? '';
}

/** A Vibbr event id has the SDK's shape (`evt_` and 24 hex digits); the number keeps it distinct. */
export function benchEventId(n: number): string {
  return `evt_${n.toString(16).padStart(24, '0')}`;
}
export const benchCaseId = (n: number) => `bench-case-${n}`;
export const benchPodcastId = (n: number) => `bench-show-${n}`;
export const benchProductRef = (n: number) => `mercaria:product:bench-product-${n}`;

function base(id: string, i: number, ageMinutes: number, body: string): HydratedPost {
  const createdAt = new Date(fixtureNow - ageMinutes * 60_000).toISOString();
  return {
    id,
    user: author(i),
    authors: [],
    content: { text: body },
    attachments: {},
    metadata: {
      visibility: 'public' as PostVisibility,
      createdAt,
      updatedAt: createdAt,
    },
    engagement: {
      likes: (i * 7) % 90,
      downvotes: 0,
      reposts: (i * 3) % 20,
      replies: (i * 5) % 30,
      saves: i % 6,
      views: 120 + i * 11,
    },
    viewerState: {
      isOwner: false,
      isCollaborator: false,
      isLiked: false,
      isDownvoted: false,
      isReposted: false,
      isSaved: false,
    },
    permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
  } as HydratedPost;
}

/** The fixture's launch time: every age is counted back from it. Set by {@link benchFeedPosts}. */
let fixtureNow = Date.now();

function post(i: number): HydratedPost {
  const kind = FEED_KINDS[i % FEED_KINDS.length] ?? 'text';
  const n = i + 1;
  const id = `bench-post-${n}`;
  const p = base(id, i, 2 + i * 9, text(i));
  switch (kind) {
    case 'text':
      break;
    case 'longText':
      p.content.text = `${text(i)} ${text(i + 3)} ${text(i + 7)}`;
      break;
    case 'quote':
      p.content.text = text(i + 5);
      p.quotedPost = base(`bench-quoted-${n}`, i + 4, 300 + i * 9, text(i + 2));
      break;
    case 'repost': {
      const original = base(`bench-original-${n}`, i + 6, 400 + i * 9, text(i + 1));
      p.content.text = '';
      p.repost = { originalPost: original, actor: author(i) };
      break;
    }
    case 'article':
      p.content.text = text(i);
      p.attachments = {
        article: { articleId: `bench-article-${n}`, ...cards.article },
      };
      break;
    case 'embed':
      p.content.text = `Recorded the whole set last night. https://www.youtube.com/watch?v=${cards.embedVideoId}${n}`;
      break;
    case 'link':
      p.content.text = `${text(i)} ${cards.link.host}${cards.link.path}${n}`;
      break;
    case 'commerce':
      // A shop item is one of the post's ordered attachments; its link gives the row its card.
      p.content.text = `${cards.commerce.text}${n}`;
      p.content.attachments = [{ type: 'commerce', id: benchProductRef(n) }];
      break;
    case 'homiioCase':
      p.content.text = cards.homiioCase.text;
      p.attachments = { homiioCase: { caseId: benchCaseId(n) } };
      break;
    case 'vibbrEvent':
      p.content.text = cards.vibbrEvent.text;
      p.attachments = { vibbrEvent: { eventId: benchEventId(n) } };
      break;
    case 'podcast':
      p.content.text = cards.podcast.text;
      p.attachments = { podcast: { syraPodcastId: benchPodcastId(n) } };
      break;
    case 'communityNote':
      p.communityNote = {
        id: `bench-note-${n}`,
        text: cards.communityNote.text,
        sourceUrls: cards.communityNote.sourceUrls,
        status: 'shown',
        createdAt: p.metadata.createdAt,
      } as CommunityNoteSummary;
      break;
    case 'contentWarning':
      p.metadata.spoilerText = cards.contentWarning;
      break;
    case 'restricted':
      // Its notice (`RestrictedPostNotice`) draws in the post's detail, opened from the row.
      p.content.text = `${text(i)} ${cards.restricted}`;
      p.metadata.status = 'restricted';
      break;
    case 'poll':
      p.content.text = cards.poll.question;
      p.attachments = {
        poll: {
          question: cards.poll.question,
          options: cards.poll.options,
          endTime: new Date(fixtureNow + 3 * 86_400_000).toISOString(),
          votes: { '0': 12 + (i % 5), '1': 9, '2': 4 + (i % 3) },
          userVotes: {},
        },
      };
      break;
  }
  return p;
}

let posts: HydratedPost[] | null = null;

/** Every post of the bench feed, newest first, dated back from `now` (the first call's launch). */
export function benchFeedPosts(now: number = Date.now()): HydratedPost[] {
  if (!posts) {
    fixtureNow = now;
    posts = Array.from({ length: FEED_POST_COUNT }, (_, i) => post(i));
  }
  return posts;
}

/** The kind each post was made as, in feed order (for the test). */
export function benchFeedKind(index: number): FeedKind {
  return FEED_KINDS[index % FEED_KINDS.length] ?? 'text';
}

/**
 * One page of the home feed. The cursor is the next page's offset (`bench-<offset>`); an unknown
 * cursor reads from the top. Each page carries one trending-topics card after its
 * `interstitialAfter`-th post.
 */
export function benchFeedPage(cursor: string | null | undefined, limit?: number): BenchFeedPage {
  const all = benchFeedPosts();
  const size = Math.max(1, Math.min(limit || FEED_PAGE_SIZE, FEED_PAGE_SIZE));
  const parsed = cursor?.startsWith(CURSOR_PREFIX) ? Number(cursor.slice(CURSOR_PREFIX.length)) : 0;
  const start = Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, all.length) : 0;
  const items = all.slice(start, start + size);
  const end = start + items.length;
  const anchor = items[Math.min(fixture.interstitialAfter, items.length - 1)];
  return {
    items,
    slices: [],
    hasMore: end < all.length,
    ...(end < all.length ? { nextCursor: `${CURSOR_PREFIX}${end}` } : {}),
    totalCount: items.length,
    interstitials: anchor
      ? [{ key: `bench-trending-${start}`, kind: 'trendingTopics', afterSliceKey: anchor.id }]
      : [],
  };
}

/** `GET /trending`, as `stores/trendsStore` reads it. */
export function benchTrendsResponse() {
  return {
    recId: 'bench-trends',
    trending: fixture.trends.map((trend, index) => ({
      ...trend,
      score: trend.volume / 100,
      rank: index + 1,
      authorCount: 40 + index * 7,
      calculatedAt: new Date(fixtureNow).toISOString(),
    })),
  };
}

/**
 * The same trends as the store holds them once it has read `GET /trending`, so the card draws from
 * the first frame whether or not the store's own read (on the authenticated client) is answered.
 */
export function benchTrends(): Trend[] {
  const { recId, trending } = benchTrendsResponse();
  return trending.map((item) => ({
    id: `${item.type}:${item.name}`,
    type: item.type as Trend['type'],
    text: item.name,
    displayName: item.displayName,
    hashtag: item.type === 'hashtag' ? `#${item.name}` : item.name,
    description: item.description,
    authorCount: item.authorCount,
    score: item.score,
    volume: item.volume,
    momentum: item.momentum,
    rank: item.rank,
    created_at: item.calculatedAt,
    direction: item.momentum > 0.3 ? 'up' : item.momentum < -0.1 ? 'down' : 'flat',
    recId,
  }));
}

/** The number at the end of a bench id (`bench-case-12` → 12), or 0. */
function idNumber(id: string): number {
  const match = /(\d+)$/.exec(id);
  return match ? Number(match[1]) : 0;
}

/** `POST /cases/batch` (Homiio's `getPublicCases`): every bench case, as the SDK checks it. */
export function benchHomiioCases(ids: readonly string[]) {
  const c = cards.homiioCase;
  const known = ids.filter((id) => id.startsWith('bench-case-'));
  return {
    items: known.map((id) => ({
      id,
      title: c.title,
      area: { label: c.area, precision: 'area' },
      scheduledAt: new Date(Date.UTC(2027, 0, 10 + (idNumber(id) % 18), 9, 30)).toISOString(),
      status: c.status,
      url: `${c.url}${idNumber(id)}`,
    })),
    unavailableIds: ids.filter((id) => !id.startsWith('bench-case-')),
  };
}

/** `GET /v1/events/cards?ids=` (Vibbr's `getEventCards`): every bench event, as its guard checks it. */
export function benchVibbrEvents(ids: readonly string[]) {
  const e = cards.vibbrEvent;
  return {
    items: ids.map((id) => {
      const n = idNumber(id);
      return {
        id,
        title: e.title,
        startsAt: new Date(Date.UTC(2027, 1, 1 + (n % 20), 19, 0)).toISOString(),
        endsAt: null,
        timeZone: e.timeZone,
        status: 'published',
        coverUrl: null,
        venueName: e.venueName,
        city: e.city,
        organizerName: e.organizerName,
        priceFrom: n % 3 === 0 ? null : { amount: '8.00', currency: 'EUR' },
        free: n % 3 === 0,
        soldOut: false,
        url: `${e.url}${n}`,
      };
    }),
  };
}

/** `POST /api/podcasts/public-cards` (Syra's `getPublicPodcastCards`): every bench show, no artwork. */
export function benchSyraCards(ids: readonly string[]) {
  const s = cards.podcast;
  const known = ids.filter((id) => id.startsWith('bench-show-'));
  return {
    items: known.map((id) => ({
      id,
      title: s.title,
      author: s.author,
      showUrl: `${s.showUrl}${idNumber(id)}`,
    })),
    unavailableIds: ids.filter((id) => !id.startsWith('bench-show-')),
  };
}

interface CommerceRefInput {
  kind?: string;
  id?: string;
}

/** `POST /commerce/hydrate` (Mention's own route, `commerceService.hydrate`): every bench product, no images. */
export function benchCommerce(refs: readonly CommerceRefInput[]) {
  const c = cards.commerce;
  return {
    items: refs.map((ref) => {
      if (ref.kind !== 'product' || !ref.id?.startsWith('bench-product-')) {
        return { state: 'not_found', ref };
      }
      const n = idNumber(ref.id);
      return {
        state: 'available',
        ref: { kind: 'product', id: ref.id },
        url: `${c.url}${n}`,
        product: {
          title: c.title,
          description: c.title,
          images: [],
          primaryImage: null,
          price: c.price,
          availability: n % 4 === 0 ? 'sold' : 'in_stock',
          purchaseOptions: [],
        },
      };
    }),
  };
}

function parseJson(body: unknown): Record<string, unknown> {
  if (typeof body !== 'string') return {};
  try {
    const value: unknown = JSON.parse(body);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * The bench's answer to one request, or `undefined` when the bench has none (the network block
 * then refuses it). Matched on the path alone, whatever host the build's environment names.
 */
export function answerBenchRequest(
  method: string,
  url: string,
  body?: unknown,
): { page?: number; body: unknown } | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  const verb = method.toUpperCase();
  if (verb === 'GET' && path.endsWith('/feed/mtn')) {
    // The home feed's For You only: every other descriptor has no bench answer.
    if ((parsed.searchParams.get('descriptor') ?? 'for_you') !== 'for_you') return undefined;
    const cursor = parsed.searchParams.get('cursor');
    const limit = Number(parsed.searchParams.get('limit')) || undefined;
    const page = benchFeedPage(cursor, limit);
    return { page: Math.floor(idNumber(cursor ?? '') / FEED_PAGE_SIZE) + 1, body: page };
  }
  if (verb === 'GET' && path.endsWith('/trending')) return { body: benchTrendsResponse() };
  if (verb === 'POST' && path.endsWith('/commerce/hydrate')) {
    const refs = parseJson(body).refs;
    return { body: benchCommerce(Array.isArray(refs) ? (refs as CommerceRefInput[]) : []) };
  }
  if (verb === 'POST' && path.endsWith('/cases/batch')) {
    return { body: benchHomiioCases(stringList(parseJson(body).ids)) };
  }
  if (verb === 'GET' && path.endsWith('/v1/events/cards')) {
    return { body: benchVibbrEvents((parsed.searchParams.get('ids') ?? '').split(',')) };
  }
  if (verb === 'POST' && path.endsWith('/api/podcasts/public-cards')) {
    return { body: benchSyraCards(stringList(parseJson(body).ids)) };
  }
  return undefined;
}
