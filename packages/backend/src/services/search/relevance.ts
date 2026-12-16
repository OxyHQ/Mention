import { textFingerprint, isNearCopy, type TextFingerprint } from '../quality/textCopies';
import {
  ruleBasedTopicClassifier,
  withoutIncidentalScience,
} from '../moderation/contentClassification/TopicClassifier';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { topicName } from '../topics/topicNames';
import { isBrowsingSearch, type SearchIntent } from '../quality/consume/search';
import { ownText, isHashtagStuffed, hasBrokenBody } from '../quality/postShape';
import { hasAttentionFlood } from '../quality/textQuality';

interface ResultText {
  content?: { text?: string; title?: string; article?: { title?: string } };
  documents?: readonly { title?: string | null }[];
  replyContext?: unknown;
  metadata?: { hashtags?: readonly string[] };
  user?: { id?: string };
}

export function searchSubject(query: string) {
  const name = topicName(query);
  return isTopicSlug(name) ? name : undefined;
}

// A plain category query asks for the subject. A more specific query
// ("food bank", "sports betting") must still find the phrase as written.
const INCIDENTAL = {
  food: /\b(?:food (?:for thought|banks?|assistance|support|stamps?|aid|insecurity|poisoning)|(?:out of|without|need) food|food (?:and|[+&]) (?:meds|medicine|rent|bills)|food benefits|alojamiento y comida|sin comida|banco de alimentos|donaci[oó]n de comida|reparto de comida|comida de traje)\b/giu,
  sports: /\bsports (?:betting|bets|books?|watches|cars?)\b/giu,
};

function subjectProse(text: string, subject: string | undefined) {
  if (subject === 'science') return withoutIncidentalScience(text);
  if (subject === 'food' || subject === 'sports') return text.replace(INCIDENTAL[subject], ' ');
  return text;
}

// Keep the readable page and its chronological watermark intact. Score
// only visible signals. Neither repetition nor a URL buys relevance.
export function relevantSearchResults<T extends ResultText>(
  items: T[],
  intent: SearchIntent,
  mode: 'page' | 'preview' = 'page',
): T[] {
  const query = intent.textQuery.trim().normalize('NFC').toLowerCase();
  if (
    (mode === 'page' && items.length < 2) ||
    !isBrowsingSearch(intent) ||
    query.length > 80 ||
    !/^[\p{L}\p{M}\p{N}]+(?: +[\p{L}\p{M}\p{N}]+){0,4}$/u.test(query) ||
    /\bor\b/u.test(query)
  )
    return items;

  const subject = searchSubject(query);
  // The small All tab can show fewer than five rather than pad it with
  // incidental references. Every literal hit remains available under Posts.
  const curated = mode === 'preview' && subject !== undefined;
  const suffix = query.length >= 4 && !query.endsWith('s') ? 's?' : '';
  const phrase = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])${query.replace(/ +/g, '\\s+')}${suffix}(?![\\p{L}\\p{M}\\p{N}_])`,
    'iu',
  );
  // A category label on its own cannot corroborate itself in a title or body.
  const alone =
    subject &&
    ruleBasedTopicClassifier.classify({ text: query, hashtagsNorm: [] }).includes(subject);
  const removeLabel = alone ? new RegExp(phrase.source, 'giu') : undefined;
  const score = (item: T, body: string, prose: string) => {
    if (
      hasBrokenBody(body) ||
      hasAttentionFlood(body) ||
      /^\s*\[?object Object\]?(?:\s|$)/u.test(body) ||
      (body.includes('#') && isHashtagStuffed(body))
    )
      return -1;
    const tags = item.metadata?.hashtags ?? [];
    const title = item.content?.title || item.content?.article?.title;
    // A single card describes a shared story. An arbitrary link in a
    // newsletter or roundup should not act as the whole post's headline.
    const headline =
      (title || (item.documents?.length === 1 ? item.documents[0].title : ''))?.slice(0, 200) ?? '';
    const focus = subjectProse(prose, subject);
    const heading = headline ? subjectProse(ownText(headline).normalize('NFC'), subject) : '';
    const direct =
      phrase.test(heading) || tags.some((tag) => tag.toLowerCase().replace(/^#/, '') === query);
    const at = focus.search(phrase);
    const text = heading + ' ' + focus;
    const supported =
      subject &&
      ruleBasedTopicClassifier
        .classify({
          text: removeLabel ? text.replace(removeLabel, ' ') : text,
          hashtagsNorm: tags.map(topicName),
          focused: true,
        })
        .includes(subject);
    if (direct) return supported ? 6 : 5;
    if (supported && at >= 0) return item.replyContext ? 3 : 4;
    if (at < 0) return supported ? 2 : phrase.test(prose) ? 1 : 0;
    return at < 100 && !item.replyContext ? 2 : 1;
  };

  const rows = items
    .map((item) => {
      const body = item.content?.text?.slice(0, 1200) ?? '';
      const prose = ownText(body).normalize('NFC');
      return { item, score: score(item, body, prose), prose };
    })
    .sort((a, b) => b.score - a.score);

  // Federated copies can have different URLs, bylines and post ids.
  // Keep the strongest instance first. Never drop hits from a paged search.
  const seen: TextFingerprint[] = [];
  const authors = new Map<string, number>();
  let strong = true;
  const first: T[] = [];
  const repeated: T[] = [];
  const copies: T[] = [];
  for (const { item, prose, score } of rows) {
    if (curated && score < 2) break;
    if (strong && score < 4) {
      first.push(...repeated);
      repeated.length = 0;
      strong = false;
    }
    const print = textFingerprint(prose);
    if (print) {
      if (seen.some((other) => isNearCopy(other, print))) {
        copies.push(item);
        continue;
      }
      seen.push(print);
    }
    const author = item.user?.id;
    const count = author ? (authors.get(author) ?? 0) : 0;
    if (author) authors.set(author, count + 1);
    // Rotate strong results without elevating passing mentions above
    // an author's original subject coverage.
    if (subject && strong && count >= 2) repeated.push(item);
    else first.push(item);
  }
  return curated ? [...first, ...repeated] : [...first, ...repeated, ...copies];
}
