/**
 * Pluggable topic classification for the Stage-A deterministic baseline.
 *
 * The {@link TopicClassifier} interface is the seam that lets the cheap,
 * deterministic {@link RuleBasedTopicClassifier} be swapped for an
 * AI/embedding-based classifier later WITHOUT changing any call-site: the
 * baseline classifier depends on the interface, not the implementation.
 */

import { KEYWORD_TOPIC_RULES, isTopicSlug, type TopicSlug } from './taxonomy';
import { SUBTOPICS, withParentTopics } from './topicHierarchy';
import { ownText } from '../../quality/postShape';
import { escapeRegExp } from '@oxy.so/utils/text';

/** Minimal, already-normalized input a topic classifier needs. */
export interface TopicClassifierInput {
  /** Lowercased post text (may be empty). */
  text: string;
  /** Canonical hashtags (lowercase, no `#`, alias-mapped, deduped). */
  hashtagsNorm: readonly string[];
  /** Original normalized tags before e.g. basketball becomes sports. */
  hashtags?: readonly string[];
}

/**
 * Maps post content to a deduplicated list of canonical topic slugs. Pure and
 * deterministic. Implementations MUST only emit slugs from the canonical
 * taxonomy ({@link TopicSlug}).
 */
export interface TopicClassifier {
  classify(input: TopicClassifierInput): string[];
}

// JS \b treats accented letters as separators. Compile one Unicode matcher per topic.
const WORD = String.raw`[\p{L}\p{M}\p{N}_]`;
const children = SUBTOPICS.map((t) => ({ topic: t.slug, keywords: [t.en, t.es, ...t.terms] }));
const childrenByTag = new Map<string, TopicSlug>();
for (const child of children) {
  for (const term of child.keywords)
    childrenByTag.set(term.toLowerCase().replace(/[- ]/g, ''), child.topic);
}

const COMPILED_KEYWORD_RULES = [...KEYWORD_TOPIC_RULES, ...children].map(({ topic, keywords }) => ({
  topic,
  pattern: new RegExp(`(?<!${WORD})(?:${keywords.map(escapeRegExp).join('|')})(?!${WORD})`, 'iu'),
}));

/**
 * Deterministic, rule-based topic classifier. Combines two signal sources:
 *  1. Canonical hashtags that directly map to a topic slug.
 *  2. Whole-word keyword/phrase matches in the post text.
 *
 * Hashtag-driven topics are added first (first-seen order preserved), then
 * keyword-driven ones, then deduplicated. Returns `[]` when nothing matches.
 */
export class RuleBasedTopicClassifier implements TopicClassifier {
  classify(input: TopicClassifierInput): string[] {
    const topics: TopicSlug[] = [];

    for (const tag of input.hashtagsNorm) {
      if (isTopicSlug(tag)) topics.push(tag);
    }

    for (const tag of input.hashtags ?? input.hashtagsNorm) {
      const child = childrenByTag.get(tag);
      if (child) topics.push(child);
    }

    const prose = ownText(input.text).normalize('NFC');
    if (prose) {
      for (const rule of COMPILED_KEYWORD_RULES) {
        if (rule.pattern.test(prose)) {
          topics.push(rule.topic);
        }
      }
    }

    return withParentTopics(topics);
  }
}

/** Default singleton used by the baseline classifier until an AI classifier is injected. */
export const ruleBasedTopicClassifier = new RuleBasedTopicClassifier();
