import { ruleBasedTopicClassifier } from '../moderation/contentClassification/TopicClassifier';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { topicName } from '../topics/topicNames';
import { isBrowsingSearch, type SearchIntent } from '../quality/consume/search';
import { ownText, isHashtagStuffed } from '../quality/postShape';
import { hasAttentionFlood } from '../quality/textQuality';

interface ResultText {
  content?: { text?: string; title?: string };
  metadata?: { hashtags?: readonly string[] };
}

// Keep the readable page and its chronological watermark intact. Score
// only what a reader can see. Repetition never buys extra relevance, and
// a URL, hidden translation or passing reference alone cannot lead a page.
export function relevantSearchResults<T extends ResultText>(items: T[], intent: SearchIntent): T[] {
  const query = intent.textQuery.trim().normalize('NFC').toLowerCase();
  if (
    items.length < 2 ||
    !isBrowsingSearch(intent) ||
    query.length > 80 ||
    !/^[\p{L}\p{M}\p{N}]+(?: +[\p{L}\p{M}\p{N}]+){0,4}$/u.test(query) ||
    /\bor\b/u.test(query)
  )
    return items;

  const name = topicName(query);
  const subject = isTopicSlug(name) ? name : undefined;
  const phrase = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])${query.replace(/ +/g, '\\s+')}(?![\\p{L}\\p{M}\\p{N}_])`,
    'iu',
  );
  const score = (item: T) => {
    const body = item.content?.text?.slice(0, 1200) ?? '';
    if (hasAttentionFlood(body) || (body.includes('#') && isHashtagStuffed(body))) return -1;
    const tags = item.metadata?.hashtags ?? [];
    const title = item.content?.title?.slice(0, 200) ?? '';
    if (phrase.test(title) || tags.some((tag) => tag.toLowerCase().replace(/^#/, '') === query))
      return 4;
    if (
      subject &&
      ruleBasedTopicClassifier
        .classify({ text: title + ' ' + body, hashtagsNorm: tags.map(topicName), focused: true })
        .includes(subject)
    )
      return 3;
    const at = ownText(body).normalize('NFC').search(phrase);
    if (at < 0) return 0;
    return at < 100 ? 2 : 1;
  };
  return items
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score)
    .map((row) => row.item);
}
