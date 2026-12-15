/**
 * Pluggable topic classification for the Stage-A deterministic baseline.
 *
 * The {@link TopicClassifier} interface is the seam that lets the cheap,
 * deterministic {@link RuleBasedTopicClassifier} be swapped for an
 * AI/embedding-based classifier later WITHOUT changing any call-site: the
 * baseline classifier depends on the interface, not the implementation.
 */

import { POLITICAL_NAMES, KEYWORD_TOPIC_RULES, isTopicSlug, type TopicSlug } from './taxonomy';
import { SUBTOPICS, topicLabelVariants, withParentTopics } from './topicHierarchy';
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
  /** A topic timeline needs more evidence than a passing list item. */
  focused?: boolean;
}

/**
 * Maps post content to a deduplicated list of canonical topic slugs. Pure and
 * deterministic. Implementations MUST only emit slugs from the canonical
 * taxonomy ({@link TopicSlug}).
 */
export interface TopicClassifier {
  classify(input: TopicClassifierInput): string[];
}

// In Spanish, plural "los tenis" and "un par de tenis" refer to shoes.
// Mask just that occurrence before either the parent or child rule runs.
// Other evidence ("mis tenis para jugar al tenis", #tenis) still counts.
const TENNIS_SHOES =
  /(?<![\p{L}\p{M}\p{N}_])(?:los|unos|mis|tus|sus|estos|esos|aquellos|nuestros|vuestros|pares\s+de|par\s+de)\s+tenis(?![\p{L}\p{M}\p{N}_])/giu;

// A genre or a criminal investigation alone is not research. Mask only
// the ambiguous phrase so a second, independent science signal survives.
export function withoutIncidentalScience(text: string): string {
  return text.replace(
    /(?<![\p{L}\p{M}\p{N}_])(?:science[\s-]+fiction|ciencia[\s-]+ficci[oó]n|investigadores (?:policiales|de la polic[ií]a|de la guardia civil|del caso))(?![\p{L}\p{M}\p{N}_])/giu,
    ' ',
  );
}

// JS \b treats accented letters as separators. Compile one Unicode matcher per topic.
const WORD = String.raw`[\p{L}\p{M}\p{N}_]`;
const children = SUBTOPICS.map((t) => ({ topic: t.slug, keywords: [t.en, t.es, ...t.terms] }));
const figureTags = new Set(POLITICAL_NAMES.map((name) => name.replace(/[- ]/g, '')));
const childrenByTag = new Map<string, TopicSlug>();
// A short display label can stand alone or be a tag without being a prose keyword.
const standaloneLabels = new Map<string, TopicSlug>();
for (const child of SUBTOPICS) {
  for (const label of [child.en, child.es]) {
    for (const spelling of topicLabelVariants(label)) {
      childrenByTag.set(spelling.toLowerCase(), child.slug);
      standaloneLabels.set(spelling.toUpperCase(), child.slug);
    }
  }
  if ('displayEs' in child) {
    standaloneLabels.set(child.displayEs.toUpperCase(), child.slug);
    childrenByTag.set(child.displayEs.toLowerCase().replace(/[- ]/g, ''), child.slug);
  }
  for (const term of child.terms)
    childrenByTag.set(term.toLowerCase().replace(/[- ]/g, ''), child.slug);
}

const rules = [...KEYWORD_TOPIC_RULES, ...children];
const COMPILED_KEYWORD_RULES = rules.map(({ topic, keywords }) => ({
  topic,
  pattern: new RegExp(`(?<!${WORD})(?:${keywords.map(escapeRegExp).join('|')})(?!${WORD})`, 'iu'),
}));

// Index by the first word of each term. One pass over prose narrows the rules,
// while the original Unicode pattern still decides phrases, punctuation and boundaries.
const words = new RegExp(`${WORD}+`, 'gu');
const rulesByWord = new Map<string, Set<number>>();
const unindexed = new Set<number>();
for (const [index, rule] of rules.entries()) {
  for (const keyword of rule.keywords) {
    const first = keyword.normalize('NFC').toUpperCase().match(words)?.[0];
    if (!first) {
      unindexed.add(index);
      continue;
    }
    const indices = rulesByWord.get(first) ?? new Set<number>();
    indices.add(index);
    rulesByWord.set(first, indices);
  }
}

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
      if (figureTags.has(tag)) topics.push('politics');
      const child = childrenByTag.get(tag);
      if (child) topics.push(child);
    }

    const prose = withoutIncidentalScience(
      ownText(input.text)
        .normalize('NFC')
        .replace(TENNIS_SHOES, ' ')
        // A suit in a card game or a verb of precedence is not a surname.
        .replace(
          /\btrump[ -](?:cards?|suits?|tricks?)\b|\b(?:can|could|will|would|should|must|may|always|never)\s+trump\b/giu,
          ' ',
        )
        // A prescription alone is not a recipe. Preserve any other culinary evidence.
        .replace(/\brecetas? (?:médicas?|electrónicas?|de medicamentos|de farmacia)\b/giu, ' '),
    );
    if (prose) {
      const candidates = new Set(unindexed);
      const upper = prose.toUpperCase();
      const label = standaloneLabels.get(upper);
      if (label) topics.push(label);
      for (const word of upper.match(words) ?? []) {
        const matches = rulesByWord.get(word);
        if (matches) for (const index of matches) candidates.add(index);
      }
      // Preserve taxonomy order, even when phrases overlap or occur in reverse order.
      for (const index of [...candidates].sort((a, b) => a - b)) {
        const rule = COMPILED_KEYWORD_RULES[index];
        if (!input.focused || !prose.includes(',')) {
          if (rule.pattern.test(prose)) topics.push(rule.topic);
          continue;
        }
        // A feature list like "photos, music and drawings" by itself is
        // weak evidence for music. Keep a second hit outside that item,
        // or a separate explicit hashtag, title or classification.
        const match = rule.pattern.exec(prose);
        if (!match) continue;
        const rest = prose.slice(match.index + match[0].length);
        const listed =
          /,\s*$/u.test(prose.slice(0, match.index)) &&
          /^(?:\s*,|\s+(?:and|or|y|o)\s)/iu.test(rest);
        if (!listed || rule.pattern.test(rest)) topics.push(rule.topic);
      }
    }

    return withParentTopics(topics);
  }
}

/** Default singleton used by the baseline classifier until an AI classifier is injected. */
export const ruleBasedTopicClassifier = new RuleBasedTopicClassifier();
