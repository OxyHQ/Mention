import { hiddenTopicNames, topicName } from './topicNames';

/**
 * Topics that are never stored against a person and never steer what a person is
 * shown, whatever they engage with, select or hide.
 *
 * `health` is here by a legal decision: a topic that reveals something about a
 * person's health is not kept in any per-user store, used as a ranking or
 * personalisation input, or offered as a profile or ad signal.
 *
 * The line is between a LABEL ON A POST and a SIGNAL ABOUT A USER. A post may
 * still carry `health` in `classification_topics` and its topic refs: search,
 * trending, safety and the topic pages read the post, not the person. What may
 * not exist is anything keyed by a user that records, weighs or reacts to the
 * topic: learned topic weights, hidden topics, onboarding interests, followed
 * hashtags that resolve to it, the recent-topics set.
 *
 * This is the ONE definition. Every per-user writer and reader goes through the
 * helpers below instead of naming the slug, so adding a topic here is the whole
 * change. Every name is first resolved through {@link topicName}, so the hashtag
 * aliases (`#fitness`, `#mentalhealth`, …) and the spelling variants of a label
 * (`mental_health`, `Mental Health`, `#health`) reach the same answer as the slug.
 */
export const EXCLUDED_USER_SIGNAL_TOPICS = ['health'] as const;

const EXCLUDED: ReadonlySet<string> = new Set(EXCLUDED_USER_SIGNAL_TOPICS);

/** Whether a topic, label or hashtag names an excluded topic (or an alias of one). */
export function isExcludedUserTopic(name: unknown): boolean {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  return trimmed.length > 0 && EXCLUDED.has(topicName(trimmed));
}

/** `names` without the excluded ones, in order, keeping the original spelling. */
export function withoutExcludedUserTopics<T extends string>(names: readonly T[]): T[] {
  return names.filter((name) => !isExcludedUserTopic(name));
}

/** Learned topic preferences (`{ topic }` entries) without the excluded topics. */
export function withoutExcludedTopicPreferences<T extends { topic?: unknown }>(
  preferences: readonly T[],
): T[] {
  return preferences.filter((preference) => !isExcludedUserTopic(preference.topic));
}

/**
 * Whether any label of a post is an excluded topic.
 *
 * Free-form classifier labels (`diabetes`, `oncology`) are not in the taxonomy and
 * cannot be recognised one by one. A post that is itself classified under an
 * excluded topic is therefore treated as one whole: it teaches nothing about the
 * viewer, under any of its labels.
 */
export function carriesExcludedUserTopic(labels: Iterable<unknown>): boolean {
  for (const label of labels) if (isExcludedUserTopic(label)) return true;
  return false;
}

/**
 * Every stored spelling an excluded topic is known by: the slugs and each alias or
 * label that resolves to one. For a purge, which compares stored text rather than
 * calling {@link isExcludedUserTopic}; the migration that deletes existing rows
 * carries this list, and a test keeps the two equal.
 */
export function excludedUserTopicNames(): string[] {
  return [...hiddenTopicNames(EXCLUDED_USER_SIGNAL_TOPICS)].sort();
}
