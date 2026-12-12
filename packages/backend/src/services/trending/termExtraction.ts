/**
 * Trend-term extraction — what a post contributes to the trending vocabulary.
 *
 * Pure and synchronous: no DB, no network, no clock. It runs inside the Stage-A
 * {@link BaselineContentClassifier} on EVERY post (native and federated) at
 * ingest, so its cost is paid once per post rather than once per batch over a
 * day of posts.
 *
 * The one idea worth stating plainly: **a hashtag is not a special kind of
 * thing**. `#FIFA`, `#fifa` and a bare `FIFA` in a sentence all reduce to the
 * term `fifa`, and from there they are counted together. Trending used to have a
 * hashtag lane and a topic lane, which meant a story only registered if someone
 * typed a `#` — and the lane that was easiest to fill was the one that filled up.
 * Measuring words instead is what lets a burst be detected from prose.
 *
 * What comes out is CANDIDATES, not trends. This step is deliberately generous
 * and cheap; deciding which candidates are actually bursting is
 * {@link ./trendScoring}'s job, and it has the whole corpus to compare against
 * whereas this has one post.
 */

import {
  cashtagForHashtag,
  cashtagTrendTerm,
  findCashtagAliases,
  MtnConfig,
} from '@mention/shared-types';
import { stripMentionPlaceholders } from '@mention/shared-types/mentions';
import { scanTextEntities, stripTextEntities } from '@mention/shared-types/textEntities';

/**
 * Function words dropped before phrases are built, unioned across the languages
 * Mention actually carries (en/es/it/pt/fr/de).
 *
 * A UNION rather than a per-language list on purpose: terms live in one shared
 * space (that is the point of the previous paragraph), a post can be bilingual,
 * and language detection is a separate signal that can be absent entirely. The
 * cost of the union is that a word which is a function word in one language and
 * a content word in another is lost for both — checked, and the overlap is words
 * like `come`/`son`/`van` that no one would recognise as a trend on their own.
 *
 * Deliberately NOT shared with `GIF_STOPWORDS` (gifLibrary). That set exists to
 * strip noise from a dictionary-free GIF search query —
 * twenty-odd tokens tuned for search recall. This one exists to keep phrases
 * from gluing across function words. Same technique, different jobs; fusing them
 * would tie the trending vocabulary to a search-index detail.
 */
export const TREND_TERM_STOPWORDS: ReadonlySet<string> = new Set([
  // English
  'the',
  'and',
  'for',
  'are',
  'but',
  'not',
  'you',
  'all',
  'any',
  'can',
  'had',
  'her',
  'was',
  'one',
  'our',
  'out',
  'day',
  'get',
  'has',
  'him',
  'his',
  'how',
  'its',
  'new',
  'now',
  'old',
  'see',
  'two',
  'who',
  'boy',
  'did',
  'she',
  'use',
  'way',
  'from',
  'they',
  'this',
  'that',
  'with',
  'have',
  'been',
  'were',
  'what',
  'when',
  'your',
  'said',
  'each',
  'them',
  'then',
  'than',
  'some',
  'very',
  'just',
  'into',
  'only',
  'over',
  'also',
  'back',
  'because',
  'about',
  'after',
  'again',
  'their',
  'there',
  'these',
  'those',
  'would',
  'could',
  'should',
  'still',
  'being',
  'doing',
  'going',
  'really',
  'like',
  'dont',
  'cant',
  'wont',
  'thats',
  'here',
  'much',
  'more',
  'most',
  'even',
  'well',
  'want',
  'need',
  'make',
  'made',
  'know',
  'think',
  'people',
  'time',
  'good',
  'today',
  'yeah',
  'okay',
  'https',
  'http',
  'www',
  'com',
  // Question words, modals and auxiliaries. Closed-class: a language gains new
  // nouns constantly and new modals almost never, so these can be listed
  // exhaustively and will never accidentally exclude a subject. `why` and
  // `will` both reached the live trending list before this line existed.
  'why',
  'whom',
  'whose',
  'which',
  'will',
  'shall',
  'must',
  'might',
  'may',
  'does',
  'doing',
  'done',
  'didnt',
  'doesnt',
  'isnt',
  'arent',
  'wasnt',
  'werent',
  'hasnt',
  'havent',
  'couldnt',
  'wouldnt',
  'shouldnt',
  'youre',
  'theyre',
  'weve',
  'youve',
  'theyve',
  'ill',
  'ive',
  'youll',
  'theyll',
  'mine',
  'yours',
  'ours',
  'theirs',
  'himself',
  'herself',
  'itself',
  'myself',
  'yourself',
  'themselves',
  'anyone',
  'someone',
  'everyone',
  'nobody',
  'anything',
  'everything',
  'nothing',
  'somewhere',
  'anywhere',
  'everywhere',
  // Spanish
  'de',
  'el',
  'la',
  'lo',
  'al',
  'que',
  'los',
  'las',
  'del',
  'por',
  'con',
  'una',
  'uno',
  'para',
  'como',
  'pero',
  'sus',
  'les',
  'más',
  'mas',
  'este',
  'esta',
  'esto',
  'esos',
  'esas',
  'ese',
  'eso',
  'hay',
  'son',
  'ser',
  'está',
  'esta',
  'están',
  'estan',
  'muy',
  'todo',
  'toda',
  'todos',
  'todas',
  'porque',
  'cuando',
  'donde',
  'desde',
  'hasta',
  'sobre',
  'entre',
  'tiene',
  'tienen',
  'hace',
  'hacer',
  'puede',
  'ahora',
  'siempre',
  'nunca',
  'también',
  'tambien',
  'aunque',
  'nada',
  'algo',
  'otro',
  'otra',
  'gente',
  'año',
  'años',
  'día',
  'días',
  'vez',
  'ver',
  // Calendar vocabulary describes WHEN a post was written, not what it is
  // about. Capitalization made weekday names look like entities in English;
  // keeping the equivalents together prevents the same leak moving languages.
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'lunes',
  'martes',
  'miércoles',
  'miercoles',
  'jueves',
  'viernes',
  'sábado',
  'sabado',
  'domingo',
  'lunedì',
  'lunedi',
  'martedì',
  'martedi',
  'mercoledì',
  'mercoledi',
  'giovedì',
  'giovedi',
  'venerdì',
  'venerdi',
  'sabato',
  'segunda',
  'terça',
  'terca',
  'quarta',
  'quinta',
  'sexta',
  'lundi',
  'mardi',
  'mercredi',
  'jeudi',
  'vendredi',
  'samedi',
  'dimanche',
  'montag',
  'dienstag',
  'mittwoch',
  'donnerstag',
  'freitag',
  'samstag',
  'sonntag',
  // Italian
  'che',
  'non',
  'per',
  'con',
  'una',
  'del',
  'della',
  'dei',
  'delle',
  'sono',
  'come',
  'più',
  'piu',
  'anche',
  'questo',
  'questa',
  'quando',
  'perché',
  'perche',
  'essere',
  'fare',
  'molto',
  'tutto',
  'tutti',
  'solo',
  'dopo',
  // Portuguese
  'não',
  'nao',
  'uma',
  'você',
  'voce',
  'pela',
  'pelo',
  'isso',
  'mais',
  'mesmo',
  'ainda',
  'quem',
  'onde',
  'está',
  'estão',
  'estao',
  'fazer',
  'muito',
  // French
  'les',
  'des',
  'une',
  'est',
  'pas',
  'pour',
  'que',
  'qui',
  'dans',
  'sur',
  'avec',
  'sont',
  'plus',
  'mais',
  'tout',
  'tous',
  'être',
  'etre',
  'cette',
  'nous',
  'vous',
  'leur',
  'même',
  'meme',
  'faire',
  'comme',
  // German
  'der',
  'die',
  'das',
  'und',
  'ist',
  'nicht',
  'ein',
  'eine',
  'mit',
  'auf',
  'für',
  'fur',
  'von',
  'dem',
  'den',
  'des',
  'auch',
  'sich',
  'aber',
  'wie',
  'noch',
  'nur',
  'schon',
  'sind',
  'wird',
  'werden',
  'haben',
  'kann',
  // German pronouns, modals and particles. The list was English-heavy, and a
  // live batch showed what that costs: `ich`, `danke` and `dir` were reported
  // as trends, and a dump of stored terms was thick with `wenn`, `jetzt`,
  // `bitte` and `könnte`. Closed-class in German exactly as in English, so
  // naming them all is safe.
  'ich',
  'mich',
  'mir',
  'dich',
  'dir',
  'ihm',
  'ihn',
  'ihnen',
  'uns',
  'euch',
  'wir',
  'ihr',
  'sie',
  'wenn',
  'dann',
  'jetzt',
  'immer',
  'wieder',
  'sehr',
  'mehr',
  'viel',
  'ganz',
  'etwas',
  'nichts',
  'alles',
  'jede',
  'jeder',
  'kein',
  'keine',
  'könnte',
  'konnte',
  'muss',
  'müssen',
  'mussen',
  'soll',
  'sollte',
  'will',
  'wollen',
  'darf',
  'dürfen',
  'durfen',
  'mag',
  'möchte',
  'mochte',
  'hat',
  'hatte',
  'habe',
  'war',
  'waren',
  'wurde',
  'worden',
  'bin',
  'bist',
  'sein',
  'seine',
  'ihre',
  'mein',
  'meine',
  'dein',
  'deine',
  'danke',
  'bitte',
  'oder',
  'weil',
  'dass',
  'damit',
  'durch',
  'gegen',
  'ohne',
  'über',
  'uber',
  'unter',
  'zwischen',
  'nach',
  'vor',
  'bei',
  'zum',
  'zur',
  'als',
  'man',
  // `mal` reached the live list: a particle in German ("just", "times") and an
  // adverb in French ("badly"). A word that is closed-class in two of the
  // languages this network carries cannot be a subject in either.
  'mal',
  'eben',
  'halt',
  'gern',
  'gerne',
  'toll',
  'super',
]);

/**
 * Whether a stored term is nothing but stop words.
 *
 * Applied at DETECTION as well as at extraction (see the trending batch), so a
 * term stored under an older word list cannot keep trending until the window
 * rolls past it.
 *
 * A phrase counts only when EVERY word in it is a stop word: `will` is noise,
 * `will smith` is a person, and a phrase is exactly where a stop word stops
 * being one.
 */
export function isTrendStopWord(term: string): boolean {
  const words = term.split(' ').filter((word) => word.length > 0);
  return words.length > 0 && words.every((word) => TREND_TERM_STOPWORDS.has(word));
}

/**
 * Splits text into SEGMENTS at anything that is not a letter, digit, apostrophe
 * or space. Punctuation, emoji and symbols all end a segment, which is what
 * stops a phrase from being built across a comma or a line break — `Kremer,
 * Orioles` must not become the phrase `kremer orioles`, because nobody wrote it.
 *
 * Uses Unicode property escapes, which is safe HERE and would not be in the
 * frontend: this module is backend-only (Bun), while mobile Hermes rejects
 * `\p{...}` at runtime (see Oxy build-and-runtime-traps, Hermes).
 */
const SEGMENT_BOUNDARY = /[^\p{L}\p{N}' ]+/u;

/**
 * URL runs, located by the shared scanner from
 * `@mention/shared-types/textEntities` — the same definition the renderer
 * linkifies — so a link that a reader sees as one link is one thing here too.
 * `bareWww` stays on: a `www.…` run is a link somebody pasted, and its path
 * segments are no more a topic than a scheme-bearing one's.
 *
 * The rest of the tokenizer below keeps its own patterns deliberately. They are
 * not entity definitions — they encode this module's stripping ORDER, which is
 * load-bearing (see the sequence in {@link collectTrendPhrases}) — so folding
 * them into a shared scanner would unify things that only look alike.
 */
const URL_SCAN = { kinds: ['url'] } as const;
/** Strips @mentions and the `#` marker (keeping the tag's word). */
const MENTION_PATTERN = /@[\p{L}\p{N}_.-]+(?:@[\p{L}\p{N}.-]+)?/gu;

/*
 * NOTE on ordering: `stripMentionPlaceholders` runs FIRST, before any pattern
 * below. A native mention is stored as `[mention:<id>]` — the display form with
 * an `@handle` only exists after hydration — so nothing here would ever see it,
 * and the tokenizer would split the placeholder into the literal word `mention`
 * plus a user id and count both as things people were talking about.
 */

/**
 * A rendered federated mention: `[Display Name](handle@instance.tld)`.
 *
 * Removed WHOLE — label and target — and this is the single most important
 * thing this module strips. A federated reply is stored in exactly this shape,
 * and neither half is a topic: the label is somebody's display name and the
 * target is their handle plus their server. Left in, every reply donated its
 * recipient to the trending vocabulary, and the terms that reached the live
 * list were other people's handles (`weedbunt`, `tergiversatrix`), their
 * display names (`ez growing colder`) and instance domains — including
 * `mention`, harvested from `@someone@mention.earth`, which is how this
 * instance's own domain came to trend on it.
 *
 * The `@` on the target is optional because the stored form omits it.
 */
const MENTION_LINK_PATTERN = /\[[^\]\n]*\]\(\s*@?[\p{L}\p{N}_.-]+@[\p{L}\p{N}.-]+\s*\)/gu;

/**
 * Any other markdown link: the LABEL is kept (it is prose the author wrote) and
 * the target is dropped, because a URL's path segments are not words anybody
 * said.
 */
const MARKDOWN_LINK_PATTERN = /\[([^\]\n]*)\]\([^)\n]*\)/gu;

/**
 * A bare `handle@instance.tld` with no leading `@` and no markdown around it.
 *
 * The same leak by another route — a handle pasted into prose, or a mention
 * whose markdown did not survive whatever rewrote the text. Also catches email
 * addresses, which are likewise not topics.
 */
const BARE_HANDLE_PATTERN = /(?<![\p{L}\p{N}])[\p{L}\p{N}_.-]+@[\p{L}\p{N}.-]+/gu;

/** A token below the length floor survives only as an ALL-CAPS acronym. */
const MIN_ACRONYM_LENGTH = 2;

/** Input a post contributes. Framework-agnostic — no ORM, no Post model. */
export interface TrendTermInput {
  /** Visible post text (plain text, original case — the case carries acronyms). */
  text?: string | null;
  /** Canonical hashtags for the post (lowercase, `#`-stripped, already deduped). */
  hashtags?: readonly string[];
  /**
   * The post's detected languages (ISO 639-1, primary first).
   *
   * Read for ONE purpose: deciding whether capitalization can mean anything
   * here. See {@link capitalizationNamesThings}.
   */
  languages?: readonly string[];
}

/**
 * Languages whose orthography capitalizes EVERY noun, not just proper ones.
 *
 * In German `Tag` is "day", `Menschen` is "people" and `Land` is "country" —
 * all capitalized mid-sentence, exactly like a name. The naming rule below
 * reads that capital as "this word names something", which is true in English,
 * Spanish, French and Italian and false in German, so it admitted the whole
 * dictionary: `Tag` reached the live trending list from eight posts wishing
 * each other a nice day.
 *
 * This is a fact about ORTHOGRAPHY, not a vocabulary list. It has two entries
 * because two languages do this, and it does not go stale as new words appear —
 * which is the whole reason it is a language set rather than the German stop
 * words it would otherwise take to fix the same bug.
 *
 * The consequence is deliberate: in these languages a term can only reach the
 * list as a HASHTAG its author chose to write. Case cannot tell a name from a
 * noun there, so nothing is guessed from it.
 */
const NOUN_CAPITALIZING_LANGUAGES: ReadonlySet<string> = new Set(['de', 'lb']);

/** Whether a mid-sentence capital is evidence of naming, for these languages. */
function capitalizationNamesThings(languages: readonly string[] | undefined): boolean {
  if (!languages || languages.length === 0) return true;
  return !languages.some((code) => NOUN_CAPITALIZING_LANGUAGES.has(code.toLowerCase()));
}

/**
 * Extract this post's candidate trend terms, in reading order, deduplicated and
 * capped at `MtnConfig.trending.terms.maxTermsPerPost`.
 *
 * Reading order matters for the cap: the subject of a post is almost always near
 * its start, so truncating the tail costs the least. Never sorted — a sort would
 * make the cap keep whichever terms happen to be alphabetically early.
 */
export function extractTrendTerms(input: TrendTermInput): string[] {
  const { minTokenLength, maxTokenLength, maxTermsPerPost } = MtnConfig.trending.terms;

  const terms: string[] = [];
  const seen = new Set<string>();

  const push = (term: string): void => {
    if (seen.has(term) || terms.length >= maxTermsPerPost) return;
    seen.add(term);
    terms.push(term);
  };

  // A cashtag the registry knows enters as ONE term, its own (`$fair`), under
  // every spelling of it: `$FAIR`, `⊜FAIR`, `#FairCoin` and the bare word
  // `FairCoin` are one subject, so they are one count, and none of them is also
  // a term of its own. First, as the explicit tag the author chose it to be.
  const cashtags = cashtagAliasesInProse(input.text);
  for (const { entry } of cashtags) push(cashtagTrendTerm(entry));
  for (const hashtag of input.hashtags ?? []) {
    const entry = cashtagForHashtag(hashtag);
    if (entry) push(cashtagTrendTerm(entry));
  }

  // A window onto a longer capitalized name is not a subject of its own. For
  // example, `New York City` used to donate `city`, `york` and `york city`, and
  // those fragments could independently clear the author floor. Keep only a
  // complete naming run; a shorter alias still enters from posts that actually
  // use it on its own (`Trump` as well as `Donald Trump`).
  for (const phrase of collectTrendPhraseEntries(
    withoutCashtagAliases(input.text, cashtags),
    input.languages,
  )) {
    if (phrase.whole) push(phrase.text);
  }

  // Caller-supplied hashtags last: a tag that never appeared in the visible text
  // (the composer's own tag field, or a federated `tag` array) is still a term,
  // but the body is what the post is about, so the cap protects the body first.
  for (const hashtag of input.hashtags ?? []) {
    if (cashtagForHashtag(hashtag)) continue;
    const token = normalizeToken(hashtag);
    if (token && isKeepableToken(hashtag, token, minTokenLength, maxTokenLength)) {
      push(token);
    }
  }

  return terms;
}

/** The cashtag aliases a text writes, outside its links (`…/tags#faircoin` is part of an address). */
function cashtagAliasesInProse(text: string | null | undefined) {
  const found = findCashtagAliases(text);
  if (found.length === 0 || !text) return found;
  const links = scanTextEntities(text, URL_SCAN);
  return found.filter(({ start, end }) =>
    links.every((link) => end <= link.start || start >= link.end),
  );
}

/**
 * `text` with each cashtag alias cut out: a comma in its place, so the words on
 * either side of it never glue into a phrase nobody wrote.
 */
function withoutCashtagAliases(
  text: string | null | undefined,
  aliases: readonly { start: number; end: number }[],
): string | null | undefined {
  if (!text || aliases.length === 0) return text;
  let out = '';
  let cursor = 0;
  for (const { start, end } of aliases) {
    out += `${text.slice(cursor, start)} , `;
    cursor = end;
  }
  return out + text.slice(cursor);
}

/**
 * Every phrase a text yields, deduplicated and in reading order — UNCAPPED.
 *
 * Split out from {@link extractTrendTerms} because labelling needs the full set
 * rather than a post's first dozen: it counts how many posts of a trend share a
 * phrase, and a cap applied per post would silently bias that count toward
 * whatever happened to be written early. Same tokenizing and the same stop
 * words either way, so the two can never disagree about what a phrase IS.
 */
/**
 * A post's PROSE — its text with everything that is not someone's words removed.
 *
 * Links, mention placeholders, handles and the `#` marker all go. Exported
 * because two steps need exactly this and reading different text is how they
 * disagree: extraction stripped links and the label's surface-form step did
 * not, so `NBA` was displayed as `Nba`. Ten bot posts linked to
 * `rawchili.com/nba/…` and one wrote "the NBA\u2019s next" — the most frequent
 * spelling was the lower-case one inside the URLs, which reads as a term nobody
 * ever capitalized.
 */
export function stripNonProse(text: string | null | undefined): string {
  const withoutLinks = stripMentionPlaceholders(text ?? '')
    // Mention links first: they are the shape most likely to contain something
    // that looks like prose, so removing them whole has to happen before the
    // generic link rule salvages their label.
    .replace(MENTION_LINK_PATTERN, ' ')
    .replace(MARKDOWN_LINK_PATTERN, '$1 ');

  return (
    stripTextEntities(withoutLinks, URL_SCAN)
      // Bare handles BEFORE `@mention`s: the `@mention` pattern would otherwise
      // match the `@instance.tld` half of `someone@instance.tld` and leave the
      // orphaned local part behind as a word.
      .replace(BARE_HANDLE_PATTERN, ' ')
      .replace(MENTION_PATTERN, ' ')
      // The `#` marker goes, the word stays: this single character is the whole
      // difference between `#fifa` and `fifa`, and collapsing it here is what puts
      // tagged and untagged posts about the same thing into one count.
      .replace(/#/g, '')
  );
}

/**
 * A phrase as the tokenizer SAW it, rather than as a string.
 *
 * {@link collectTrendPhrases} lowercases and joins, which throws away the case
 * evidence the moment it is read. That is right for the term index — a term is a
 * retrieval key — and exactly wrong for labelling, which has to tell `Donald
 * Trump` (two words that both name something) from `Orioles trade` (a name plus
 * an ordinary word). Re-deriving that in the labeller would mean a SECOND
 * tokenizer, and two tokenizers disagreeing about what a phrase is is the
 * failure this module's header already argues against.
 */
export interface TrendPhrase {
  /** The lowercased phrase — exactly the string `collectTrendPhrases` emits. */
  text: string;
  /**
   * One flag per word of {@link text}, in order: did that word NAME something
   * here? Invariant: `names.length === text.split(' ').length`.
   */
  names: readonly boolean[];
  /**
   * Whether this phrase was a COMPLETE naming run — nothing that names anything
   * sat immediately on either side of it in the post.
   *
   * This is what stops a two-word window onto a longer name being reported as
   * the name. With `maxPhraseTokens: 2`, "Martin Luther King" emits `luther
   * king` and "the New York Yankees" emits `york yankees` (`New` is dropped as a
   * stop word, so it does not even bound the run from the inside) — both look
   * like whole names and both are fragments.
   */
  whole: boolean;
}

/**
 * Every phrase in a post, with the case evidence kept.
 *
 * The emission CONDITION is untouched from what it always was — the same runs,
 * the same n-grams, the same order — so {@link collectTrendPhrases} is a pure
 * projection of this and `extractTrendTerms` is byte-identical. That matters
 * more than it looks: two extraction rules coexisting in one window would leave
 * stored terms with no version to tell them apart.
 */
export function collectTrendPhraseEntries(
  text: string | null | undefined,
  languages?: readonly string[],
): TrendPhrase[] {
  const { minTokenLength, maxTokenLength, maxPhraseTokens } = MtnConfig.trending.terms;

  const entries: { text: string; names: boolean[]; whole: boolean }[] = [];
  const indexOf = new Map<string, number>();

  const push = (phrase: string, names: boolean[], whole: boolean): void => {
    const at = indexOf.get(phrase);
    if (at !== undefined) {
      // Second sighting of the same phrase in the SAME post. Both flags are
      // facts about the post — "somewhere in it this word was written as a
      // name", "somewhere in it this phrase stood alone" — so they OR together.
      // Keeping the first sighting would let sentence order decide: a post
      // opening "Donald Trump said…" has `donald` at position 0, where nothing
      // ever names, and would prove nothing about a name written out twice.
      const seen = entries[at];
      for (let i = 0; i < seen.names.length; i++) seen.names[i] ||= names[i];
      seen.whole ||= whole;
      return;
    }
    indexOf.set(phrase, entries.length);
    entries.push({ text: phrase, names, whole });
  };

  // Two ways a capital can fail to mean anything. A post with no lower-case
  // letter at all carries NO case information — it is shouting, not naming — and
  // in a language that capitalizes every noun the capital never distinguished a
  // name in the first place.
  const carriesCase = /\p{Ll}/u.test(text ?? '') && capitalizationNamesThings(languages);

  const cleaned = stripNonProse(text);

  for (const segment of cleaned.split(SEGMENT_BOUNDARY)) {
    // Each RUN is a stretch of consecutive keepable tokens. A dropped token
    // (stop word, too short, purely numeric) ends the run rather than being
    // skipped over, so phrases never span a word the writer actually used.
    let run: { token: string; names: boolean }[] = [];
    // Naming-ness of the token that BOUNDS the current run on either side — the
    // dropped word that ended the previous run, and the one about to end this
    // one. A run's own neighbours are not enough to answer `whole`: in "nobody
    // beats the New York Yankees", `New` is a stop word, so the run is `[york,
    // yankees]` and `york yankees` looks complete. The capital on `New` is the
    // evidence that a name continues to its left.
    let leadingName = false;

    const flush = (trailingName: boolean): void => {
      for (let start = 0; start < run.length; start++) {
        // A single word is emitted only when it NAMES something (see
        // `namesSomething`). A phrase is emitted when any of its words does:
        // `Kremer trade` is a story even though `trade` is an ordinary word.
        if (run[start].names) {
          push(
            run[start].token,
            [run[start].names],
            !(start > 0 ? run[start - 1].names : leadingName) &&
              !(start + 1 < run.length ? run[start + 1].names : trailingName),
          );
        }
        for (let size = 2; size <= maxPhraseTokens && start + size <= run.length; size++) {
          const words = run.slice(start, start + size);
          if (words.some((word) => word.names)) {
            push(
              words.map((word) => word.token).join(' '),
              words.map((word) => word.names),
              !(start > 0 ? run[start - 1].names : leadingName) &&
                !(start + size < run.length ? run[start + size].names : trailingName),
            );
          }
        }
      }
      run = [];
    };

    let position = 0;
    for (const raw of segment.split(' ')) {
      const token = normalizeToken(raw);
      const names = carriesCase && position > 0 && /^\p{Lu}/u.test(raw);
      if (!token || !isKeepableToken(raw, token, minTokenLength, maxTokenLength)) {
        // The dropped token bounds the run it just ended AND the one that starts
        // after it, judged by the same rule a kept token gets.
        flush(names);
        leadingName = names;
        position += raw.length > 0 ? 1 : 0;
        continue;
      }
      run.push({ token, names });
      position += 1;
    }
    // A segment boundary is punctuation or a line start; nothing names across it.
    flush(false);
  }

  return entries;
}

export function collectTrendPhrases(
  text: string | null | undefined,
  languages?: readonly string[],
): string[] {
  return collectTrendPhraseEntries(text, languages).map((entry) => entry.text);
}

/**
 * Lowercase, strip apostrophes at the EDGES (punctuation), and reduce an
 * English contraction to the word it is built on.
 *
 * `i'll`, `there's` and `don't` reached the stored term lists intact, because
 * an interior apostrophe is part of the token. Every one of them is a pronoun
 * or auxiliary glued to another — the stop-word list holds the base word, and
 * cutting at the apostrophe is what lets it do its job. It also folds `it's`
 * onto `it` rather than leaving two spellings of one function word.
 *
 * The cut is at the FIRST apostrophe, so a possessive (`orioles'`) and a name
 * that contains one (`o'brien`) behave differently on purpose: the possessive
 * loses nothing, and `o'brien` reduces to `o`, which the length floor then
 * drops — a name lost, but a name that no burst can be built on anyway.
 */
function normalizeToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^'+|'+$/g, '')
    .split("'")[0];
}

/**
 * Whether a token can carry a trend.
 *
 * The length floor has one exception, and it is load-bearing: a SHORT ALL-CAPS
 * token is an acronym (`AI`, `EU`, `UN`, `F1`), which is exactly the shape of
 * things that trend. Without the exception the floor silently deletes a whole
 * class of real topics, and raising the floor's exception to lowercase would
 * readmit every two-letter particle in six languages.
 */
function isKeepableToken(
  raw: string,
  token: string,
  minTokenLength: number,
  maxTokenLength: number,
): boolean {
  if (token.length > maxTokenLength) return false;
  if (TREND_TERM_STOPWORDS.has(token)) return false;
  // Purely numeric tokens (counts, years, scores) are never the subject.
  if (!/\p{L}/u.test(token)) return false;

  if (token.length >= minTokenLength) return true;
  return token.length >= MIN_ACRONYM_LENGTH && raw === raw.toUpperCase();
}
