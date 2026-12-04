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
    'sextape sextapes sexvideo sexvideos ' +
    'hugetits kink kinktober kinky lewdart lewds lewdtwt milfs niceass nudeart nudegirl ' +
    'nudemale nudemodel nudephotography oralsex orgasm penis precum pussy r18 r18g sexcam ' +
    'sexting sextoy sextoys sissy slut sluts thickcock wetpussy whore whores xxxvideo ' +
    'xxxvideos yiff порно эротика エロ えろ エロ画像 エロ動画 エロ漫画'
  ).split(' '),
);

/**
 * What makes a run-together word — a hashtag, or a token of a handle — an adult
 * one. Letters that also occur across ordinary words are matched only where a
 * word begins or ends, and next to what only adult content puts beside them:
 * "bds movement" is not "bdsm", "unixporn" and "becaspornuestrofuturo" are not
 * pornography, "aeroticket" is not erotic.
 */
const ADULT_PARTS: readonly RegExp[] = [
  // No ordinary word holds these.
  /onlyfans|pornhub|pornograph|pornstar|blowjob|handjob|footjob|cumshot|cumslut|gangbang|deepthroat|bukkake|futanari|femdom|chemsex|titties|masturbat|buttplug|dildo(?!g$)|camgirl|boobs/u,
  /(?<!commodity)fetish/u,
  /pussy(?!cat|willow|r+iot)/u,
  // "shentai" is Chinese.
  /(?<!s)hentai/u,
  // "stevensfwart" is Steven's safe art; "nonsfw" asks for none.
  /^nsfw|(?<!^no)nsfw$/u,
  /^erotic|erotica$|erotic(?:art|writ|stor|hypno|fiction|photo|roman|author|audio|book)|(?:gay|soft|male|female|audio|queer|furry)erotic/u,
  /^bdsm(?:$|art|bondage|community|couple|daily|dom|education|gear|kink|life|model|photo|play|porn|relationship|scene|slave|stor|sub|toy)|bdsm$/u,
  // "…porn" is a whole genre of admiring things: only these make it pornography.
  /^porn(?:$|o$|os$|ograf|ograph|star|hub|art(?:ist)?s?$|vid|pics?$|gifs?$|addict)/u,
  /(?:amateur|bdsm|cartoon|ebony|femboy|fetish|furry|gay|hardcore|hentai|latina|lesbian|milf|nsfw|softcore|teen|yiff)porn(?:o|os|s|art|vid|videos?|gifs?|pics?|stars?)?$/u,
  /^(?:adult|ai|anime|asian|bi|free|gif|hot|my|real|sex|solo|trans|video|vr)porn(?:o|os|s|art|videos?)?$/u,
];

const hasAdultPart = (word: string): boolean => ADULT_PARTS.some((part) => part.test(word));

/**
 * Whether a hashtag names adult content. Any case, with or without its `#`;
 * `big_boobs` reads as `bigboobs`.
 */
export function isAdultHashtag(hashtag: string): boolean {
  const tag = hashtag.normalize('NFKC').toLowerCase().replace(/^#+/, '').replace(/_/g, '');
  if (!tag) return false;
  return isNsfwHashtag(tag) || ADULT_TAGS.has(tag) || hasAdultPart(tag);
}

/** What a handle may say that a hashtag says as a whole word. */
const ADULT_HANDLE_PARTS = /big(?:cock(?!tail)|dick(?!ens|inson)|tits)|18plus/u;
/** A server whose name says what its accounts post. */
const ADULT_DOMAIN = /nsfw|hentai|pornograph|(?:^|\.)porn\.|\.porn$|\.xxx$/u;

/**
 * Whether a handle (`name` or `name@server`) says its account is adult. Read
 * word by word (`celuniamoon_sfw` holds no "nsfw"), and without the whole-tag
 * list: people are called Dick, and write from Sussex.
 */
export function isAdultHandle(handle: string): boolean {
  const [local, domain = ''] = handle.normalize('NFKC').toLowerCase().replace(/^@/, '').split('@');
  return (
    local
      .replace(/\.bsky\.social$/, '')
      .split(/[._-]+/)
      .some((word) => hasAdultPart(word) || ADULT_HANDLE_PARTS.test(word)) ||
    ADULT_DOMAIN.test(domain)
  );
}

/** Words and phrases matched as whole words in free text. */
const ADULT_TERMS = [
  'nsfw',
  // "Food porn" is a good dinner.
  '(?<!(?:book|car|cloud|desk|earth|food|map|nature|sky|word) )porn(?:o|os|ography|ographic|hub|stars?)?',
  'порно',
  'onlyfans',
  'fansly',
  'hentai',
  'rule ?34',
  'milfs?',
  'blow ?jobs?',
  // One word: "second hand jobs" are not these.
  'handjobs?',
  'footjobs?',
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

/** "No NSFW", "anti-porn", "DNI porn bots": said to keep it away. */
const REFUSED =
  '(?<!(?<![\\p{L}])(?:no|not|non|anti|without|zero|never|dni|block|blocks|sin|kein|keine|pas de|nada de)[\\s:-]{1,3})';

/**
 * A letter, mark or digit on either side means the term is part of another word;
 * a refusal before it (or "-free" after) means the opposite.
 */
const ADULT_WORDS = new RegExp(
  `(?<![\\p{L}\\p{M}\\p{N}])${REFUSED}(?:${ADULT_TERMS.join('|')})(?![\\p{L}\\p{M}\\p{N}]|-free)`,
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
