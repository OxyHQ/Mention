import { resolveTrendConcept } from '../../../services/trending/conceptRegistry';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { topicName } from '../../../services/topics/topicNames';
import { ruleBasedTopicClassifier } from '../../../services/moderation/contentClassification/TopicClassifier';
import { withParentTopics } from '../../../services/moderation/contentClassification/topicHierarchy';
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

// Registry feeds for arbitrary slugs keep their exact membership semantics.
// Apply the stronger conversational rule only on curated subject pages.
export function belongsInSubject(post: CandidatePost, subject: string) {
  const body = getPrimaryVariant(post.content ?? {})?.text ?? '';
  return (!post.isReply && !addressesGroup(body)) || timelineSubjects(post).includes(subject);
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
  const concepts = (conversation ? [] : (input.terms ?? [])).flatMap((term) => {
    const topic = resolveTrendConcept(term, input.languages ?? [])?.topic;
    return topic ? [topic] : [];
  });
  return withParentTopics([
    ...concepts,
    ...(conversation ? [] : (input.topics ?? [])).map(topicName),
    ...ruleBasedTopicClassifier.classify({
      text: weakProse ? (input.title ?? '') : text,
      hashtagsNorm: tags,
      focused: input.focused,
    }),
  ]);
}

export function usesReaderInterests(id: string): boolean {
  return id === 'for_you' || id === 'explore' || id === 'videos' || id === 'media';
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
