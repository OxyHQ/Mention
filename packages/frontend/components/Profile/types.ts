import type { ViewStyle, TextStyle, StyleProp } from 'react-native';
import type { Href } from '@/lib/navigation/router';
import type { AccountKind } from '@oxy.so/core';
import type { TrustLevel } from '@oxy.so/contracts';
import type { ProfileData } from '@/hooks/useProfileData';

/**
 * Profile Screen Types
 * Centralized type definitions following industry standards
 */

import type { FollowButton, FollowVerb, useAuth } from '@oxy.so/services/ui/client';
import type { ProfileIslandInput } from './island/ProfileIslandList';

// Tab configuration
export const TAB_NAMES = [
  'posts',
  'replies',
  'videos',
  'media',
  'likes',
  'reposts',
  'mentions',
  'feeds',
  'starter_packs',
  'lists',
] as const;

/**
 * Tabs only a CHANNEL account's profile has, appended after {@link TAB_NAMES}.
 *
 * A separate list rather than another entry in `TAB_NAMES` filtered back out for
 * everybody else, because the two directions are not the same statement:
 * `CHANNEL_EXCLUDED_TABS` names tabs a channel CANNOT FILL, while this names one
 * that only a channel HAS. Folding them together would make `TAB_NAMES` a list
 * no account actually gets, and every reader of it would have to consult the
 * filter to know what it means.
 *
 * - **`writers`** — the people this channel has already named on its posts. It
 *   exists at all only because `UserSettings.channel.signPosts` is a channel-only
 *   setting: a person's post has no writer distinct from its author, so the tab
 *   has no subject anywhere else. Whether a given channel gets it is a second,
 *   RUNTIME question — see {@link buildProfileTabDescriptors}.
 */
export const CHANNEL_ONLY_TAB_NAMES = ['writers'] as const;

/**
 * Tabs only an ORGANIZATION or PROJECT account's profile has, appended after
 * {@link TAB_NAMES} — same shape of list as {@link CHANNEL_ONLY_TAB_NAMES}, for
 * the same reason: `jobs` is a tab those two kinds HAVE, not a subset of the
 * static strip filtered back out for everybody else.
 *
 * - **`jobs`** (OxyHQ/Mention#952) — a Mention job listing's employer must be
 *   an organization or project account (`MENTION_JOB_ELIGIBLE_EMPLOYER_KINDS`
 *   in `@mention/shared-types`, enforced server-side by `jobAuthority.ts`), so
 *   no other kind can ever have one to show. Unlike `writers`, this tab is
 *   NOT conditional on a second runtime disclosure — an org/project account
 *   with zero jobs still gets the tab, showing its own "no jobs yet" state,
 *   because (unlike a channel's writers list) there is no privacy reason to
 *   hide an empty one.
 */
export const ORGANIZATION_ONLY_TAB_NAMES = ['jobs'] as const;

/** Career history belongs to personal accounts; organizations publish jobs. */
export const PERSONAL_ONLY_TAB_NAMES = ['experience'] as const;

export type ProfileTab =
  | (typeof TAB_NAMES)[number]
  | (typeof CHANNEL_ONLY_TAB_NAMES)[number]
  | (typeof ORGANIZATION_ONLY_TAB_NAMES)[number]
  | (typeof PERSONAL_ONLY_TAB_NAMES)[number]
  | 'shop';

/**
 * The static tabs a CHANNEL account's profile does NOT get.
 *
 * Not one rule with five instances — THREE separate findings across five tabs,
 * and the differences matter, because the day one of these mechanisms changes it
 * is the reason recorded here that says whether the tab should come back:
 *
 * - **`replies`** — a channel is a publisher, not a conversant. Nobody may reply
 *   to a channel post (`utils/channelReplyGate.ts`, which keys on the post
 *   AUTHOR's account kind at five write sites), so the tab could only ever hold
 *   the channel's OWN replies — and the only ones it can author are the
 *   continuations of its own threads, which are not replies in any sense a reader
 *   would recognise and which already render inside the root's slice on the
 *   `posts` tab (`ThreadSlicingService` groups on `threadId` + `oxyUserId`, and
 *   the root is a root, so `restrictToRoots` keeps it there). A tab whose entire
 *   contents are a second copy of another tab's, under a name that describes
 *   neither, is worse than no tab.
 *
 *   This used to read "the channel may not author one either", citing
 *   `PostCreationService`'s refusal of `publishAsOxyUserId` together with
 *   `parentPostId`. That refusal now has ONE verified exception —
 *   `continuesOwnThread`, for a continuation of a thread the same account
 *   started (`utils/threadContinuation.ts`) — so the old half of the reason is
 *   false while the conclusion survives on the stronger half above. The reason a
 *   `replies` tab would come back is unchanged and unmet: someone would have to
 *   be able to reply to a channel, which is the thing the five write sites exist
 *   to prevent.
 *
 * - **`likes`** — the tab does not read the channel's posts at all; it reads the
 *   `Like` collection keyed by the LIKER (`gatherAuthorLikes` →
 *   `Like.find({ userId })`). Every writer of that row takes the liker from an
 *   authenticated session (`likePost`) or from a resolved remote actor (the AP
 *   inbox). A channel can never be a session subject — `isDelegatedActAsEligibleKind`
 *   refuses the kind — so no row can ever name one.
 *
 * - **`feeds`, `starter_packs`, `lists`** — all three are OWNED resources, and in
 *   all three the owner column has exactly one meaningful writer: the session
 *   subject. `CustomFeed.ownerOxyUserId`, `StarterPack.ownerOxyUserId` and
 *   `AccountList.ownerOxyUserId` are each set from `req.user.id` on create, no
 *   create route takes an act-for parameter (`publishAsOxyUserId` exists only on
 *   post creation and on the channel-settings route), and no update route can
 *   reassign an owner. A channel cannot own one, so the tab is not merely empty —
 *   it asks a question the account can never answer. (`FeedGenerator.createdBy`
 *   and mirrored starter packs have a second writer, the atproto mirror, but it
 *   only ever names a `type: 'federated'` account Mention resolved through the
 *   identity bridge, which never requests `kind: 'channel'`.)
 *
 * `boosts` is deliberately NOT here, and the near-miss is worth stating: a boost
 * IS one of the channel's own `Post` rows (the tab is `buildAuthorFeedMatch` plus
 * `boostOf != null` — the same rows the posts tab filters), so it is a well-formed
 * question about a channel. `PostCreationService` does refuse a boost together
 * with `publishAsOxyUserId` today, so the tab is currently empty in practice, but
 * that refusal is a statement about the boost ROW ("its own row belongs to the
 * booster"), not about channels — unlike the five above, nothing about the
 * account kind is what empties it.
 *
 * Lane tabs are unaffected: a lane's owner is an `oxyUserId` and a channel
 * account is one, so a channel has lanes like any other publisher.
 */
const CHANNEL_EXCLUDED_TABS = [
  'replies',
  'likes',
  'feeds',
  'starter_packs',
  'lists',
] as const satisfies readonly ProfileTab[];

/**
 * The static tabs this account kind's profile shows, in strip order.
 *
 * The ONE place the tab set is derived from the account kind. An absent kind
 * reads as `personal` (the column's default), which is also every federated and
 * unresolved profile — none of which is a channel.
 */
export function profileTabsForAccountKind(kind: AccountKind | undefined): readonly ProfileTab[] {
  if (kind === 'organization' || kind === 'project') {
    return [...TAB_NAMES, ...ORGANIZATION_ONLY_TAB_NAMES];
  }
  if (kind === 'personal' || kind === undefined) return [...TAB_NAMES, ...PERSONAL_ONLY_TAB_NAMES];
  if (kind !== 'channel') return TAB_NAMES;
  const excluded = CHANNEL_EXCLUDED_TABS as readonly ProfileTab[];
  return [...TAB_NAMES.filter((tab) => !excluded.includes(tab)), ...CHANNEL_ONLY_TAB_NAMES];
}

/**
 * The verb a profile's follow button speaks. Following a community is joining
 * it; every other account is followed. The SDK button takes a verb, not a kind,
 * so this kind→verb rule is the app's, and this is the one place it lives.
 */
export function followVerbForAccountKind(kind: AccountKind | undefined): FollowVerb {
  return kind === 'community' ? 'join' : 'follow';
}

/**
 * One tab of a profile, as the tab bar actually renders it.
 *
 * The profile's tab strip stopped being a fixed tuple the moment a publisher
 * could add lanes to it: a lane tab is DYNAMIC, its position depends on how many
 * lanes the profile has, and there is no compile-time name for it. So the strip
 * is built at runtime and every consumer addresses a tab by its {@link key} —
 * never by a hardcoded index, which is silently wrong the moment anything is
 * inserted before it and throws nothing when it is (the stats row simply jumps
 * to the wrong tab).
 */
export interface ProfileTabDescriptor {
  /** Stable identity: a {@link ProfileTab} name, or `lane:<laneId>`. */
  key: string;
  /** What the tab bar shows. A lane tab is labelled with the lane's own name. */
  label: string;
  /**
   * The surface this tab renders. Every lane tab renders `posts` — a lane is a
   * lens over the author's original posts — and is told apart by {@link laneId}.
   */
  tab: ProfileTab;
  /** Set on a LANE tab only: the lane whose posts the tab shows. */
  laneId?: string;
}

/** A lane as the tab strip needs it: the id it routes by and the name it shows. */
export interface LaneTabInput {
  id: string;
  name: string;
}

/** The selection key of one lane's tab. */
export function laneTabKey(laneId: string): string {
  return `lane:${laneId}`;
}

/**
 * The profile's tab strip: the static tabs this account KIND gets, with the
 * publisher's lane tabs spliced in directly AFTER `posts`.
 *
 * That position is the point of the feature — a lane is a second reading of the
 * same body of work, so it belongs beside the main tab rather than past Lists
 * where nobody scrolls. It is also exactly why `REPLIES_TAB_INDEX = 1` and
 * `BOOSTS_TAB_INDEX = 5` had to go: with one lane they name the wrong tabs.
 *
 * The kind is taken here rather than by the caller filtering afterwards, so a
 * screen cannot render a strip a channel has no business having by forgetting a
 * step — see {@link profileTabsForAccountKind} for which tabs it drops and why.
 * `labels` still covers every {@link ProfileTab}: the caller has no reason to
 * know which subset survives, and an unused label costs one `t()`.
 *
 * `disclosesWriters` is the one input the account's KIND cannot answer. Every
 * channel could have a writers tab; only a channel that NAMES its writers gets
 * one, and that is a Mention-owned setting the profile DTO does not carry — the
 * screen learns it by asking the writers endpoint, which refuses when there is
 * no list. It defaults to `false` so the tab is absent unless something
 * affirmatively says otherwise, which is the same direction the disclosure
 * itself fails in: a missing answer must never name anybody.
 *
 * `showsLikes` is the other runtime input: what an account has liked is private
 * to it unless it opted in, so the caller passes `true` for the viewer's own
 * profile or when the profile's `privacy.showLikes` says so. The server enforces
 * the same rule; this only keeps an empty tab off the strip.
 */
export function buildProfileTabDescriptors(
  labels: Readonly<Record<Exclude<ProfileTab, 'shop'>, string>>,
  lanes: readonly LaneTabInput[] = [],
  accountKind?: AccountKind,
  disclosesWriters = false,
  showsLikes = true,
  shopLabel?: string,
): ProfileTabDescriptor[] {
  const descriptors: ProfileTabDescriptor[] = [];
  for (const tab of profileTabsForAccountKind(accountKind)) {
    if (tab === 'writers' && !disclosesWriters) continue;
    if (tab === 'likes' && !showsLikes) continue;
    if (tab === 'shop') continue;
    descriptors.push({ key: tab, label: labels[tab], tab });
    if (tab === 'posts') {
      for (const lane of lanes) {
        descriptors.push({
          key: laneTabKey(lane.id),
          label: lane.name,
          tab: 'posts',
          laneId: lane.id,
        });
      }
    }
  }
  if (shopLabel) descriptors.push({ key: 'shop', label: shopLabel, tab: 'shop' });
  return descriptors;
}

/**
 * Where a tab sits in the strip right now, falling back to the first tab.
 *
 * The fallback matters twice over: a lane tab's key cannot resolve until the
 * lane list has loaded (so a deep link paints `posts` for one frame and settles
 * on the lane), and a lane deleted while somebody had its tab open resolves to
 * nothing at all rather than to a blank screen.
 */
export function profileTabIndex(descriptors: readonly ProfileTabDescriptor[], key: string): number {
  const index = descriptors.findIndex((descriptor) => descriptor.key === key);
  return index >= 0 ? index : 0;
}

/** Tabs backed by the post Feed and therefore owned by its virtualized list. */
export const VIRTUALIZED_PROFILE_FEED_TABS = [
  'posts',
  'replies',
  'likes',
  'reposts',
  'mentions',
] as const satisfies readonly ProfileTab[];

export function isVirtualizedProfileFeedTab(
  tab: ProfileTab,
): tab is (typeof VIRTUALIZED_PROFILE_FEED_TABS)[number] {
  return (VIRTUALIZED_PROFILE_FEED_TABS as readonly ProfileTab[]).includes(tab);
}

export function shouldFeedOwnProfileScroll(input: {
  tab: ProfileTab;
  isWeb: boolean;
  isPrivate: boolean;
  isOwnProfile: boolean;
}): boolean {
  return (
    !input.isWeb &&
    isVirtualizedProfileFeedTab(input.tab) &&
    !(input.isPrivate && !input.isOwnProfile)
  );
}

/** Grid tabs whose rows can be bounded by the native viewport. */
export const VIRTUALIZED_PROFILE_GRID_TABS = [
  'media',
  'videos',
  'shop',
] as const satisfies readonly ProfileTab[];

export function isVirtualizedProfileGridTab(
  tab: ProfileTab,
): tab is (typeof VIRTUALIZED_PROFILE_GRID_TABS)[number] {
  return (VIRTUALIZED_PROFILE_GRID_TABS as readonly ProfileTab[]).includes(tab);
}

export function shouldGridOwnProfileScroll(input: {
  tab: ProfileTab;
  isWeb: boolean;
  isPrivate: boolean;
  isOwnProfile: boolean;
}): boolean {
  return (
    !input.isWeb &&
    isVirtualizedProfileGridTab(input.tab) &&
    !(input.isPrivate && !input.isOwnProfile)
  );
}

// Bottom sheet open helper from useAuth().showBottomSheet
export type ShowBottomSheetFn = NonNullable<ReturnType<typeof useAuth>['showBottomSheet']>;

// Props for the main ProfileScreen component
export interface ProfileScreenProps {
  /**
   * Whose profile this is.
   *
   * Always passed by the caller, never read from the URL by the screen. The
   * `[username]` routes read their own segment (`useRoutedProfileUsername`);
   * the `/you` tab reads the session. Two routes, one kind of answer — which is
   * why the tab needs no override and no special case.
   */
  username: string;
  tab?: ProfileTab;
  /**
   * Opens the profile on one lane's tab. Set only by the
   * `[username]/lane/[laneId]` route; the lane's own `displayMode` decides
   * whether that tab exists at all, so an unknown id lands on `posts`.
   */
  laneId?: string;
  /**
   * The page is a ROOT TAB (the native `/you` tab), not a pushed screen. A root
   * tab has nowhere to go back to, so its header draws no Back control, like
   * every other bar tab.
   */
  isRootTab?: boolean;
}

// Keep injected follow controls aligned with the SDK's single-user contract.
export type FollowButtonComponent = React.ComponentType<
  Extract<React.ComponentProps<typeof FollowButton>, { userId: string }>
>;

// Component props for UserName
export interface UserNameProps {
  name?: string | null;
  handle?: string | null;
  /**
   * The account's reputation level (0..4). 0 or absent draws no badge; 1..4 draw
   * Bloom's `TrustBadge`. It is derived from reputation alone, so the old
   * `verified` flag no longer decides anything here.
   */
  trustLevel?: TrustLevel;
  isFederated?: boolean;
  /**
   * The account's Oxy kind. Passed alongside `isFederated` so the identity
   * marker beside the name is chosen from the account's whole state in one
   * place ({@link AccountBadge}) rather than by a per-surface conditional.
   */
  kind?: AccountKind;
  isAgent?: boolean;
  isAutomated?: boolean;
  variant?: 'default' | 'small';
  /**
   * Horizontal alignment of the stacked name row + `@handle` line. `'start'`
   * (default) keeps the left-aligned column every existing caller relies on;
   * `'center'` centers the name row (name + verified/federated/agent badges) and
   * the muted `@handle` beneath it for a classic centered profile header (used by
   * the profile About screen). Opt-in so all current callers are byte-unchanged.
   */
  align?: 'start' | 'center';
  style?: {
    name?: StyleProp<TextStyle>;
    handle?: StyleProp<TextStyle>;
    container?: StyleProp<ViewStyle>;
  };
  /**
   * Makes the name a link to this destination — an expo-router `Link`, so a
   * real `<a href>` on web.
   */
  href?: Href | null;
  /** Runs when the {@link href} link is pressed, before it navigates. */
  onPress?: () => void;
  /**
   * The name is the page's title: a heading to assistive technology, and the
   * document's `<h1>` on web. Only the profile's own header sets it — a feed
   * row naming its author is not a heading.
   */
  asHeading?: boolean;
  /**
   * Opt IN to making the federated marker open the fediverse explainer. Absent
   * (the default) leaves it a plain icon — see {@link AccountBadge}. Only the
   * profile screen passes it: that is the one surface where a reader asking
   * "what is this?" has somewhere to put the answer.
   */
  onExplainNetwork?: () => void;
  /**
   * Opt IN to making the CHANNEL marker open the channel explainer. A separate
   * prop from `onExplainNetwork` rather than a shared one, so the two dialogs
   * cannot be crossed at a call site — see {@link AccountBadge}. Only a
   * channel's own page passes it.
   */
  onExplainChannel?: () => void;
  /**
   * Opt IN to making the trust badge open the trust explainer. Absent (the
   * default) leaves the badge inert. Only an account's own profile page passes it.
   */
  onExplainTrust?: () => void;
  /**
   * Opt-in tap-to-copy for the `@handle`. Default off so the handle stays plain
   * text inside navigable parents (e.g. who-to-follow cards), letting the parent
   * receive the tap and navigate. Only the profile header enables it.
   */
  copyableHandle?: boolean;
  /** Passive element rendered inline to the right of the `@handle` on the handle line (e.g. a "Follows you" tag). */
  handleTrailing?: React.ReactNode;
}

export type UserNameComponent = React.ComponentType<UserNameProps>;

// What both headers need to draw an account at all. Everything past this point
// differs, which is why there are two headers rather than one with flags.
export interface ProfileHeaderBaseProps {
  username?: string;
  avatarUri?: string;
  /** Canonical profile link for sharing; absent disables sharing. */
  galleryShareUrl?: string | null;
  account?: Pick<ProfileData, 'kind' | 'character' | 'color' | 'avatar' | 'username'>;
  /** Drives the live-avatar swap and the presence dot; both are skipped without it. */
  profileId?: string;
}

/**
 * A CHANNEL's header. It renders the name ITSELF, because the name sits beside
 * the avatar in the compact layout rather than beneath it.
 */
export interface ChannelHeaderProps extends ProfileHeaderBaseProps {
  displayName?: string;
  trustLevel?: TrustLevel;
  UserNameComponent: UserNameComponent;
  isPrivate: boolean;
  privacySettings?: ProfileData['privacy'];
  /**
   * The channel's categories, in stored order. Only the PRIMARY (element 0) is
   * drawn here; the full list lives on the about screen.
   */
  accountCategories?: ProfileData['accountCategories'];
}

/** The follow control under a channel's header. */
export interface ChannelActionsProps {
  profileId?: string;
  isFollowing?: boolean;
  /** The channel's handle, for the follow button's accessible name. */
  username?: string;
  FollowButtonComponent: FollowButtonComponent;
}

/**
 * A PERSON's header. It leaves the name to the `UserName` block the parent
 * renders beneath it, so no name/verified props appear here.
 */
export interface ProfileHeaderProps extends ProfileHeaderBaseProps {
  isOwnProfile: boolean;
  currentUsername?: string;
  isFederated?: boolean;
  actorUri?: string;
  isFollowing?: boolean;
  FollowButtonComponent: FollowButtonComponent;
  /** See {@link followVerbForAccountKind}. */
  followVerb?: FollowVerb;
  /** Contact and notification controls rendered in the group beside Poke. */
  interactionActions?: React.ReactNode;
}

// Profile stats props
export interface ProfileStatsProps {
  /**
   * `undefined` hides the stat: a federated account whose origin did not report
   * a total has no honest number to show, and `0` would be a false one.
   */
  followingCount: number | undefined;
  followerCount: number | undefined;
  /** A community's followers are its MEMBERS, and the stat says so. */
  accountKind?: AccountKind;
  postsCount: number;
  boostsCount: number;
  repliesCount: number;
  /** Public Oxy Trust total. Only a positive total draws the stat; anything else hides it. */
  reputationTotal?: number;
  /**
   * Whether the replies stat is shown. Follows the SAME rule as the replies TAB
   * — an account that can never author a reply has no honest replies count to
   * offer, and the stat is a jump link to a tab that would not be there. The
   * caller derives it from {@link profileTabsForAccountKind} so the two cannot
   * disagree.
   */
  showReplies?: boolean;
  /**
   * Where the follow-graph stats lead. Passed in rather than built from a handle
   * because the two URL families answer it differently, and a stat row is the
   * wrong place to know which family it is on. `null` renders the count without
   * making it a link.
   */
  followingHref: Href | null;
  followersHref: Href | null;
  onPostsPress: () => void;
  onRepostsPress: () => void;
  onRepliesPress: () => void;
}

// Profile actions props
export interface ProfileActionsProps {
  isOwnProfile: boolean;
  currentUsername?: string;
  profileUsername?: string;
  profileId?: string;
  FollowButtonComponent: FollowButtonComponent;
  showBottomSheet?: ShowBottomSheetFn;
}

// Profile meta props (location, join date)
export interface ProfileMetaProps {
  location?: string;
  createdAt?: string;
  /**
   * Where the join-date row leads — the account's "about" surface. Passed in for
   * the same reason as {@link ProfileStatsProps.followingHref}: the row does not
   * know which URL family it is on. `null` renders the date as plain text with
   * no chevron, rather than a link that goes somewhere wrong.
   */
  aboutHref: Href | null;
}

// Community interface
export interface Community {
  id?: string;
  name: string;
  description?: string;
  icon?: string;
  memberCount?: number;
}

// Profile communities props
export interface ProfileCommunitiesProps {
  communities: Community[];
}

// Profile tabs content props
export interface ProfileTabsProps {
  tab: ProfileTab;
  /**
   * Present on a LANE tab: the feed is fetched by the lane's own descriptor
   * (`lane|<id>`), not as the author feed, so it must reach `<Feed>` as a filter
   * rather than as a `userId`.
   */
  laneId?: string;
  profileId?: string;
  isPrivate: boolean;
  isOwnProfile: boolean;
  isFederated?: boolean;
  actorUri?: string;
  /** Refreshes the profile chrome alongside the active tab's own content. */
  onProfileRefresh?: () => Promise<void>;
  /**
   * The summary, tabs and summary actions for the posts tab drawn natively (ProfileIsland,
   * behind EXPO_PUBLIC_BLOOM_ISLAND_FEED); the pinned post is ProfileTabs' own.
   */
  island?: Omit<ProfileIslandInput, 'pinned'>;
}

/**
 * The `[username]` layout's body.
 *
 * Declared here rather than beside either implementation because the component
 * is a PLATFORM PAIR (`ProfileChromeFrame.tsx` / `.web.tsx`): a type exported
 * from one half would resolve to the other half on the platform that shadows it,
 * and on web that is a module importing itself.
 */
export interface ProfileChromeFrameProps {
  /**
   * The `[username]` segment's navigator — a `<Slot/>`. Every implementation
   * must render it, in every branch, at one tree position; see
   * `ProfileChromeFrame.web.tsx` for what breaks when it moves.
   */
  children: React.ReactNode;
}

// Private badge props
export interface PrivateBadgeProps {
  privacySettings?: ProfileData['privacy'];
}

// Profile content (main info section) props
export interface ProfileContentProps {
  profileData: ProfileData;
  isOwnProfile: boolean;
  isPrivate: boolean;
  /** `undefined` hides the stat — see {@link ProfileStatsProps.followingCount}. */
  followingCount: number | undefined;
  followerCount: number | undefined;
  /** Present for people with earned reputation; channels do not carry an Oxy Trust balance. */
  reputationTotal?: number;
  /** The canonical handle, for surfaces that address the account by name. */
  profileHandle: string;
  /**
   * The identity block: header, and for a person the name/handle line beneath
   * it. A SLOT rather than a branch — which header an account gets, and whether
   * its name sits beside the avatar or below it, is the single biggest
   * difference between the two screens, and everything below this line is the
   * part that genuinely does not care.
   */
  identity: React.ReactNode;
  /** Whether the replies stat is shown; see {@link ProfileStatsProps.showReplies}. */
  showReplies: boolean;
  aboutHref: Href | null;
  followingHref: Href | null;
  followersHref: Href | null;
  onPostsPress: () => void;
  onRepostsPress: () => void;
  onRepliesPress: () => void;
  onLayout?: (height: number) => void;
}

// Layout constants
export const LAYOUT = {
  HEADER_HEIGHT_EXPANDED: 120,
  HEADER_HEIGHT_NARROWED: 50,
  DEFAULT_PADDING: 16,
  SCROLL_CHECK_THROTTLE: 180,
  LOAD_MORE_THRESHOLD: 500,
  FEED_LIMIT: 20,
} as const;

// Hook return types
export interface UseSubscriptionReturn {
  subscribed: boolean;
  loading: boolean;
  toggle: () => Promise<void>;
}
