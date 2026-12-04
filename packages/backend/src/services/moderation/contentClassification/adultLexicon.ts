/**
 * The words and hashtags that mean adult content, matched in what an account
 * wrote: a post's text and titles, a hashtag, a bio or a display name.
 *
 * `nsfw.ts` is the hashtag blocklist feeds exclude by; this is wider and reads
 * free text too, for the question search engines ask
 * (`services/webshell/indexability.ts`). A post nobody flagged and nobody tagged
 * `#nsfw` is still adult when it says so.
 *
 * Built for few false positives: a term with an everyday meaning ("cock",
 * "dick", "cum", "ass", "xxx", "sex") matches only as a whole hashtag or inside
 * a phrase that has no other reading.
 */

import { isNsfwHashtag } from './nsfw';

/** Whole hashtags, beyond {@link isNsfwHashtag}'s. */
const ADULT_TAGS: ReadonlySet<string> = new Set(
  (
    'anal analplay analsex assworship bigass bigcock bigcum bigdick bigtits blackcock ' +
    'cock cocks cocksucker cocksucking cum cumcum cumdump cumlover cumming cumtribute ' +
    'dick dickpic dickpics dicks fatass fuck fucked fucking fuckme fucktoy gaycock gaydick ' +
    'gaysex gilf gooner gooning hardcock horny hotass hotmilf hotsex hugecock hugedick ' +
    'hugetits kink kinktober kinky lewdart lewds lewdtwt milfs niceass nudeart nudegirl ' +
    'nudemale nudemodel nudephotography oralsex orgasm penis precum pussy r18 r18g sexcam ' +
    'sexting sextoy sextoys sissy slut sluts thickcock wetpussy whore whores xxxvideo ' +
    'xxxvideos yiff порно эротика エロ えろ エロ画像 エロ動画 エロ漫画'
  ).split(' '),
);

/** Parts that make any hashtag holding them an adult one (`bigboobs`, `fetishgear`). */
const ADULT_TAG_PARTS =
  /nsfw|hentai|fetish|onlyfans|boobs|titties|blowjob|handjob|footjob|cumshot|cumslut|bdsm|dildo|buttplug|masturbat|gangbang|deepthroat|bukkake|futanari|femdom|chemsex|sextape|sexvideo|camgirl|erotic|porn|pussy/u;

/** Hashtags that hold one of those parts and mean something else. */
const HARMLESS_TAGS =
  /^(?:abandoned|animal|architecture|art|astro|autumn|beer|bike|bird|book|bookshelf|cabin|camera|car|cat|city|coffee|data|design|desk|dog|earth|engineering|flower|food|font|garden|gear|guitar|history|house|infrastructure|interior|knife|lego|library|machine|map|moss|moto|mountain|mushroom|nature|plane|plant|room|rural|setup|ship|shelf|sky|snow|space|stationery|sunset|synth|tool|train|travel|type|urban|village|vinyl|watch|water|weather|winter|word|yarn)porn$|heterotic|^pussy(?:cat|willow|riot)/u;

/**
 * Whether a hashtag names adult content. Any case, with or without its `#`;
 * `big_boobs` reads as `bigboobs`.
 */
export function isAdultHashtag(hashtag: string): boolean {
  const tag = hashtag.normalize('NFKC').toLowerCase().replace(/^#+/, '').replace(/_/g, '');
  if (!tag) return false;
  if (isNsfwHashtag(tag) || ADULT_TAGS.has(tag)) return true;
  return ADULT_TAG_PARTS.test(tag) && !HARMLESS_TAGS.test(tag);
}

/** Parts of a handle that no ordinary name holds. */
const ADULT_HANDLE_PARTS =
  /nsfw|hentai|onlyfans|porn|boobs|titties|blowjob|cumshot|cumslut|bdsm|fetish|femdom|bigcock|bigdick|bigtits|camgirl|sexcam|sextape|chemsex|pussy|18plus/u;
/** A server whose name says what its accounts post. */
const ADULT_DOMAIN = /nsfw|porn|hentai|\.xxx$/u;

/**
 * Whether a handle (`name` or `name@server`) says its account is adult. Stricter
 * than {@link isAdultHashtag}: people are called Dick, and write from Sussex.
 */
export function isAdultHandle(handle: string): boolean {
  const [local, domain = ''] = handle.normalize('NFKC').toLowerCase().replace(/^@/, '').split('@');
  const name = local.replace(/\.bsky\.social$/, '').replace(/[._-]/g, '');
  return (ADULT_HANDLE_PARTS.test(name) && !HARMLESS_TAGS.test(name)) || ADULT_DOMAIN.test(domain);
}

/** Words and phrases matched as whole words in free text. */
const ADULT_TERMS = [
  'nsfw',
  'porn(?:o|os|ography|ographic|hub|stars?)?',
  'порно',
  'onlyfans',
  'fansly',
  'hentai',
  'rule ?34',
  'milfs?',
  'blow ?jobs?',
  'hand ?jobs?',
  'foot ?jobs?',
  'rimjobs?',
  'cum ?shots?',
  'cum ?sluts?',
  'gangbang(?:s|ed|ing)?',
  'deepthroat(?:s|ed|ing)?',
  'bukkake',
  'futanari',
  'bdsm',
  'femdom',
  'chemsex',
  'erotica',
  'dildos?',
  'butt ?plugs?',
  'masturbat(?:e|es|ed|ing|ion)',
  'nudes',
  'nude (?:pics?|photos?|videos?|selfies?)',
  'cam ?girls?',
  'cam ?sex',
  'sex ?cams?',
  'sex ?tapes?',
  'sex videos?',
  'anal sex',
  'adult content',
  'x-rated',
  'xxx (?:videos?|content|rated)',
  '(?:foot|feet) fetish',
  'feet pics',
  'dick ?pics?',
  '(?:big|huge|fat|hard|thick|black) (?:cocks?|dicks?(?! energy))',
  'suck(?:s|ing)? (?:(?:my|his|your|a) )?(?:cock|dick)s?',
  '(?:big|huge|natural) (?:tits|boobs|titties)',
  'r-18g?',
];

/** A letter, mark or digit on either side means the term is part of another word. */
const ADULT_WORDS = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}])(?:${ADULT_TERMS.join('|')})(?![\\p{L}\\p{M}\\p{N}])`,
  'u',
);

/** Scripts written without spaces between words, and the age mark. */
const ADULT_MARKS = /🔞|エロ画像|エロ動画|エロ漫画|成人向け|裏垢女子/u;

/**
 * "18+" as an age mark, not a version ("iOS 18+"), a price, a sum or a span of
 * experience ("18+ years").
 */
const AGE_MARK =
  /(?<![\p{L}\p{N}+.,$€£])(?<!(?:ios|ipados|android|macos|node|node\.js|nodejs|java|jdk|php|python|react|ruby|go|postgres|postgresql|xcode|angular|version|ver) ?)18\+(?![\p{L}\p{N}+])(?!\s*(?:\d|years?|yrs|months?|hours?|countries|languages))/u;

const HASHTAG_IN_TEXT = /#([\p{L}\p{M}\p{N}_]+)/gu;

/** Whether free text — a post, a title, a bio, a display name — says it is adult. */
export function isAdultText(text: string): boolean {
  // NFKC folds the "fancy" alphabets (𝐍𝐒𝐅𝐖) people dress these words in.
  const plain = text.normalize('NFKC').toLowerCase();
  if (ADULT_WORDS.test(plain) || ADULT_MARKS.test(plain) || AGE_MARK.test(plain)) return true;
  for (const match of plain.matchAll(HASHTAG_IN_TEXT)) {
    if (isAdultHashtag(match[1])) return true;
  }
  return false;
}
