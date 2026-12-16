import type { HydratedPost, HydratedPostSummary } from '@mention/shared-types';
import { hasAttentionFlood } from '../../../services/quality/textQuality';
import { resolveTrendConcept } from '../../../services/trending/conceptRegistry';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { topicName } from '../../../services/topics/topicNames';
import { isExcludedUserTopic } from '../../../services/topics/excludedUserTopics';
import {
  ruleBasedTopicClassifier,
  withoutIncidentalScience,
} from '../../../services/moderation/contentClassification/TopicClassifier';
import {
  varietyTopic,
  withParentTopics,
} from '../../../services/moderation/contentClassification/topicHierarchy';
import { getPrimaryVariant } from '../../../services/posts/postVariants';
import { explicitChoicePredicate, isViewerChoiceUnknown } from './viewerChoice';
import type { ViewerPreference } from './viewerPreference';
import type { CandidatePost, FeedEngineContext } from '../engine/types';

// A reader's relationship to an author, never a subject to classify or search for.
const FRIENDS_AND_FAMILY = 'friends-and-family';

export function selectedTopics(ctx: FeedEngineContext): string[] {
  const hidden = new Set(ctx.userBehavior?.hiddenTopics?.map(topicName));
  return [
    ...new Set(
      (ctx.interestTags ?? [])
        .map(topicName)
        .filter(
          (tag) =>
            tag &&
            tag !== FRIENDS_AND_FAMILY &&
            !isExcludedUserTopic(tag) &&
            !withParentTopics([tag]).some((name) => hidden.has(name)),
        ),
    ),
  ];
}

export function wantsPolitics(topics: readonly string[]): boolean {
  return withParentTopics(topics.map(topicName)).includes('politics');
}

// Old imports may be unclassified, classified only through refs or filed
// as generic news. Reuse text already loaded for screening. The reader's
// preferences never modify the persisted classification.
export function readTopics(post: CandidatePost, view = post): string[] {
  post._recommendationTopics ??= postSubjects(post, view, false);
  return post._recommendationTopics;
}

// The page cap and the cross-page mix must see the same subject even
// when a legacy import was only labelled News or carries several labels.
export function recommendationTopic(post: CandidatePost, exempt: boolean): string | undefined {
  const subjects = exempt ? post.postClassification?.topics : readTopics(post);
  return subjects?.includes('politics') ? 'politics' : varietyTopic(subjects);
}

export function timelineSubjects(post: CandidatePost): string[] {
  return postSubjects(post, post, true);
}

function postSubjects(post: CandidatePost, view: CandidatePost, focused: boolean): string[] {
  const meta = post.postClassification;
  return inferSubjects({
    focused,
    reply: post.isReply,
    body: post._recommendationText ?? getPrimaryVariant(view.content ?? {})?.text,
    title: view.content?.title,
    tags: [...(post.hashtags ?? []), ...(meta?.hashtagsNorm ?? [])],
    topics: [
      ...(meta?.topics ?? []),
      ...(meta?.topicRefs ?? []).flatMap((ref) => (ref.name ? [ref.name] : [])),
    ],
    terms: meta?.trendTerms,
    languages: meta?.languages,
  });
}

function addressesGroup(body: string): boolean {
  const text = body.trimStart();
  if (!text.startsWith('@') && !text.startsWith('[@')) return false;
  const [first, second] = scanTextEntities(text, {
    kinds: ['mentionDisplay', 'mentionPlaceholder', 'federatedHandle', 'bareHandle'],
  });
  return first?.start === 0 && !!second && !text.slice(first.end, second.start).trim();
}

// In a catalogue of links, the introduction describes the collection.
// An isolated subject in the title of the ninth link describes that one
// item. Keep the introduction, explicit tags and the post's own title.
function collectionIntro(body: string): string | undefined {
  if (!body.includes('://') || !body.includes('\n')) return;
  const links = scanTextEntities(body, { kinds: ['url'] });
  if (links.length < 4) return;
  // Multiple sources cited on the same line do not make a catalogue.
  let lineBreaks = 0;
  for (let i = 1; i < links.length && lineBreaks < 3; i++) {
    if (body.slice(links[i - 1].end, links[i].start).includes('\n')) lineBreaks++;
  }
  if (lineBreaks < 3) return;
  const intro = body.slice(0, links[0].start);
  const list = intro.search(/\n\s*(?:[-*•]|\d+[.)])\s+/u);
  return list < 0 ? intro : intro.slice(0, list);
}

// Background sound, player controls and a list of film credits are weak
// evidence. Remove only those phrases when looking for independent support.
// A separate concert, artist, song or hashtag in the post still counts.
function focusedProse(text: string): string {
  if (!/m[úu]sic/iu.test(text)) return text;
  const prose = text.replace(
    /(?<![\p{L}\p{M}\p{N}_])(?:reproductor(?:es)? de m[úu]sica|m[úu]sica de fondo|background music|music player|fotograf[íi]a y m[úu]sica)(?![\p{L}\p{M}\p{N}_])/giu,
    ' ',
  );
  // For a welcome or procession, sound is often a detail of the scene.
  if (
    !/\b(?:recibieron|recibida|recibido|recibi[óo]|acompañaron|despidieron)(?!\p{L})/iu.test(prose)
  )
    return prose;
  return prose.replace(/\b(?:con|y) m[úu]sica(?!\p{L})/giu, ' ');
}

// Registry feeds for arbitrary slugs keep their exact membership semantics.
// Apply the same focus checks on direct matches as on the shared index.
export function belongsInSubject(post: CandidatePost, subject: string) {
  const body = (getPrimaryVariant(post.content ?? {})?.text ?? '').slice(0, 1200);
  if (hasAttentionFlood(body)) return false;
  if (
    !post.isReply &&
    !addressesGroup(body) &&
    subject !== 'music' &&
    subject !== 'news' &&
    subject !== 'science' &&
    !body.includes('://') &&
    !body.includes('#')
  )
    return true;
  return timelineSubjects(post).includes(subject);
}

export function inferSubjects(input: {
  focused: boolean;
  reply?: boolean;
  body?: string | null;
  title?: string | null;
  tags?: readonly string[] | null;
  topics?: readonly string[] | null;
  terms?: readonly string[] | null;
  languages?: readonly string[] | null;
}): string[] {
  const tags = (input.tags ?? []).map(topicName);
  const body = (input.body ?? '').slice(0, 1200);
  if (input.focused && hasAttentionFlood(body)) return [];
  const text = input.title ? `${input.title.slice(0, 200)} ${body}` : body;
  if (text.includes('#')) {
    for (const entity of scanTextEntities(text, { kinds: ['url', 'hashtag'] })) {
      if (entity.kind === 'hashtag' && entity.value) tags.push(topicName(entity.value));
    }
  }
  // The baseline may already have turned a casual reply into a stored
  // category. Require deliberate evidence in a subject timeline even on
  // that path. Recommendations still screen the full text for politics.
  const conversation = input.focused && (input.reply || addressesGroup(body));
  const weakProse =
    conversation ||
    (input.focused &&
      tags.some((tag) =>
        ['presentación', 'presentacion', 'introduction', 'introductions'].includes(tag),
      ));
  const intro = input.focused && !weakProse ? collectionIntro(body) : undefined;
  const prose = weakProse ? '' : (intro ?? body);
  const musicChecked = input.focused ? focusedProse(prose) : prose;
  // A conversational transition is often the only reason a legacy
  // post was tagged News. Keep independent evidence, including #Noticias.
  const evidence =
    input.focused && /noticias/iu.test(musicChecked)
      ? musicChecked.replace(
          /(?<![\p{L}\p{M}\p{N}_])(?:en otras|(?:tengo|tenemos|traigo|traemos)(?: buenas| malas)?) noticias(?![\p{L}\p{M}\p{N}_])/giu,
          ' ',
        )
      : musicChecked;
  const requireFresh = weakProse || intro !== undefined;
  const recorded = requireFresh
    ? []
    : [
        ...(input.terms ?? []).flatMap((term) => {
          const topic = resolveTrendConcept(term, input.languages ?? [])?.topic;
          return topic ? [topic] : [];
        }),
        ...(input.topics ?? []).map(topicName),
      ];
  return withParentTopics([
    ...recorded.filter(
      (topic) =>
        (topic !== 'science' || withoutIncidentalScience(text) === text) &&
        (topic !== 'music' || musicChecked === prose) &&
        (topic !== 'news' || evidence === musicChecked),
    ),
    ...ruleBasedTopicClassifier.classify({
      text: input.title ? `${input.title.slice(0, 200)} ${evidence}` : evidence,
      hashtagsNorm: tags,
      focused: input.focused,
    }),
  ]);
}

export function usesReaderInterests(id: string): boolean {
  return id === 'for_you' || id === 'explore' || id === 'videos' || id === 'media';
}

// Generic statements from public offices often give no hint of their
// subject. Require matching evidence in *both* public byline fields. A
// surname, the word "mayor" in Spanish or a link alone is not an office.
const publicOffices: [RegExp, RegExp][] = [
  [/^(?:the )?white house$/iu, /^whitehouse$/u],
  [/^(?:la )?moncloa$/iu, /^(?:la)?moncloa$/u],
  [/^gobierno de /iu, /^gob(?:ierno)?/u],
  [/^ayuntamiento de /iu, /^(?:ayto|ayuntamiento)/u],
  [/^mayor /iu, /^(?:mayor[a-z]*|[a-z]+mayor)$/u],
  [/^(?:alcalde|alcaldesa|alcaldía) de /iu, /^alcald/u],
  [/^(?:senator|senador|senadora) /iu, /^sen(?:ator|ador|adora)?[a-z]+/u],
];

function publicOffice(user: HydratedPostSummary['user']): boolean {
  const name = user?.name?.displayName;
  if (!name || !user.username) return false;
  const handle = user.username.split('@', 1)[0].toLowerCase().replace(/[._-]/gu, '');
  return publicOffices.some(([byline, account]) => byline.test(name) && account.test(handle));
}

// Inspect only visible bylines, cards and quotes. Never look up a private
// original or follow a URL. Check titles separately so a second link
// cannot mask the first or form a spurious phrase across two headlines.
function politicalAttachment(
  post: HydratedPostSummary,
  includeBody: boolean,
  interests: NonNullable<FeedEngineContext['readerInterests']>,
): boolean {
  if (publicOffice(post.user) && !interests.chosen({ oxyUserId: post.user.id })) return true;
  if (
    post.documents?.some(
      ({ title }) => title && inferSubjects({ focused: false, title }).includes('politics'),
    )
  )
    return true;
  return (
    includeBody &&
    inferSubjects({
      focused: false,
      body: post.content?.text,
      title: post.content?.title,
    }).includes('politics')
  );
}

export function acceptsVisibleStory(post: HydratedPost, ctx: FeedEngineContext): boolean {
  if (!ctx.readerInterests?.limitPolitics) return true;
  if (politicalAttachment(post, false, ctx.readerInterests)) return false;
  if (!post.originalPost && !post.quotedPost) return true;
  const visited = new Set<string>();
  const pending = [post.originalPost, post.quotedPost];
  while (pending.length) {
    const original = pending.pop() as HydratedPost | undefined | null;
    if (!original || visited.has(original.id)) continue;
    visited.add(original.id);
    if (politicalAttachment(original, true, ctx.readerInterests)) return false;
    pending.push(original.originalPost, original.quotedPost);
  }
  return true;
}

export function readerInterests(id: string, ctx: FeedEngineContext) {
  if (
    !usesReaderInterests(id) ||
    !ctx.currentUserId ||
    isViewerChoiceUnknown(ctx) ||
    ctx.videoFilters?.relatedTo
  )
    return undefined;
  const selected = selectedTopics(ctx);
  if (!selected.length) return undefined;
  const topics = new Set(selected);
  const political = wantsPolitics(selected);
  const chosen = explicitChoicePredicate(ctx);
  return {
    selected,
    chosen,
    limitPolitics: !political,
    // Keep an explicit relationship represented, but do not let follows
    // fill a whole recommendations page with an unselected subject.
    // Following, lists and deliberate topic feeds never use this policy.
    pageFilter() {
      let represented = false;
      return (post: CandidatePost) => {
        if (political || !chosen(post) || !readTopics(post).includes('politics')) return true;
        if (represented) return false;
        represented = true;
        return true;
      };
    },
    // Following an account is an explicit choice. A learned affinity or
    // choosing News isn't a request for political recommendations.
    excludes(post: CandidatePost, view = post) {
      return !political && !chosen(post) && readTopics(post, view).includes('politics');
    },
    // Draw from different selected topics before giving a second slot to
    // the same one. Move only discovery posts, never the reader's own
    // follows or lists. Session pagination preserves the deferred scores.
    arrange(pool: CandidatePost[], limit: number, preference: ViewerPreference): CandidatePost[] {
      const room = Math.ceil(limit / 3);
      const preferred: CandidatePost[] = [];
      const represented = new Set<string>();
      const others: CandidatePost[] = [];
      for (const post of pool) {
        if (chosen(post)) continue;
        const topic =
          preferred.length < room &&
          (post._qualityWeight ?? 1) >= 1 &&
          preference.weight(post) >= 1 &&
          readTopics(post).find(
            (name) => topics.has(name) && !represented.has(withParentTopics([name])[0]),
          );
        if (topic) {
          preferred.push(post);
          represented.add(withParentTopics([topic])[0]);
        } else others.push(post);
      }
      if (!preferred.length) return pool;
      const ordered = [...preferred, ...others];
      let index = 0;
      return pool.map((post) => (chosen(post) ? post : ordered[index++]));
    },
  };
}

/** Soft boosts leave the other For You sources, safety checks and variety limits intact. */
export function interestWeight(ctx: FeedEngineContext): (post: CandidatePost) => number {
  if (!ctx.currentUserId || !ctx.interestTags?.length) return () => 1;
  const topics = new Set(ctx.readerInterests?.selected ?? selectedTopics(ctx));
  const following = new Set(
    !ctx.socialGraphUnavailable && ctx.interestTags.includes(FRIENDS_AND_FAMILY)
      ? ctx.followingIds
      : [],
  );
  return (post) => {
    if (
      (post.oxyUserId && following.has(post.oxyUserId)) ||
      post.authorship?.some((a) => a.status === 'accepted' && following.has(a.oxyUserId))
    )
      return 1.5;
    return topics.size && readTopics(post).some((topic) => topics.has(topic)) ? 1.4 : 1;
  };
}

/** Rerank the session's pending pool. Keep stored scores and source cursors
 * unchanged so a reader can still reach every deferred post. */
export function presetWeight(id: string, ctx: FeedEngineContext): (post: CandidatePost) => number {
  const now = ctx.rankingAsOf ?? Date.now();
  if (id === 'for_you' && ctx.currentUserId) return interestWeight(ctx);
  if (id === 'explore') {
    // Surface authors beyond the graph and give less widely distributed
    // posts a chance alongside the source's engagement leaders.
    return (post) => {
      const known = post.oxyUserId && ctx.followingIdSet?.has(post.oxyUserId);
      const reach =
        Math.max(0, post.stats?.likesCount ?? 0) + Math.max(0, post.stats?.boostsCount ?? 0);
      return (known ? 0.8 : 1) * (1 + 0.4 / (1 + reach / 50));
    };
  }
  if (id !== 'for_you' && id !== 'trending') return () => 1;
  return (post) => {
    const time = post.createdAt instanceof Date ? post.createdAt.getTime() : Number.NaN;
    if (!Number.isFinite(time)) return 1;
    const hours = Math.max(0, (now - time) / 3600000);
    if (id === 'for_you') return 1 + 0.6 * 0.5 ** (hours / 8);
    // Temper bursts in the first two hours. Lifetime views alone never
    // qualify a post as rising.
    const reactions =
      Math.max(0, post.stats?.likesCount ?? 0) +
      Math.max(0, post.stats?.commentsCount ?? 0) +
      Math.max(0, post.stats?.boostsCount ?? 0);
    const pace = reactions / (hours + 2);
    return 1 + 0.5 * (pace / (10 + pace));
  };
}
