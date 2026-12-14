import { ruleBasedTopicClassifier } from '../moderation/contentClassification/TopicClassifier';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { topicName } from '../topics/topicNames';
import { isBrowsingSearch, type SearchIntent } from '../quality/consume/search';
import { ownText, isHashtagStuffed } from '../quality/postShape';
import { hasAttentionFlood } from '../quality/textQuality';

interface ResultText {
  content?: { text?: string; title?: string; article?: { title?: string } };
  documents?: readonly { title?: string | null }[];
  replyContext?: unknown;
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
  // The text index can match a regular plural such as "foods" for
  // "food". Give it the same credit, never a substring like "seafood".
  const suffix = query.length >= 4 && !query.endsWith('s') ? 's?' : '';
  const phrase = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])${query.replace(/ +/g, '\\s+')}${suffix}(?![\\p{L}\\p{M}\\p{N}_])`,
    'iu',
  );
  // A category label on its own cannot corroborate itself ("science"
  // in "a public service, science and academia panel", for example).
  const alone =
    subject &&
    ruleBasedTopicClassifier.classify({ text: query, hashtagsNorm: [] }).includes(subject);
  const removeLabel = alone ? new RegExp(phrase.source, 'giu') : undefined;
  const score = (item: T) => {
    const body = item.content?.text?.slice(0, 1200) ?? '';
    if (hasAttentionFlood(body) || (body.includes('#') && isHashtagStuffed(body))) return -1;
    const tags = item.metadata?.hashtags ?? [];
    const title = item.content?.title || item.content?.article?.title;
    // A single card describes a shared story. An arbitrary link in a
    // newsletter or roundup should not act as the whole post's headline.
    const headline =
      (title || (item.documents?.length === 1 ? item.documents[0].title : ''))?.slice(0, 200) ?? '';
    if (phrase.test(headline) || tags.some((tag) => tag.toLowerCase().replace(/^#/, '') === query))
      return 4;
    const prose = ownText(body).normalize('NFC');
    const at = prose.search(phrase);
    if (
      subject &&
      ruleBasedTopicClassifier
        .classify({
          text: headline + ' ' + (removeLabel ? prose.replace(removeLabel, ' ') : prose),
          hashtagsNorm: tags.map(topicName),
          focused: true,
        })
        .includes(subject)
    )
      return 3;
    if (at < 0) return 0;
    // A standalone post usually explains an early match better than a
    // response whose context lives elsewhere. Direct subject evidence wins.
    return at < 100 && !item.replyContext ? 2 : 1;
  };
  return items
    .map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score)
    .map((row) => row.item);
}
