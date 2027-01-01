/**
 * The marks that are accents or vowel points: Latin, Greek, Cyrillic, Hebrew and
 * Arabic. Not the kana voicing marks or the Indic and Thai vowel signs, which
 * tell words apart. The same class the backend's `mention_search_fold` drops
 * (`packages/backend/drizzle/0143_accent_insensitive_search.sql`).
 */
const SEARCH_IGNORED_MARKS =
  // biome-ignore lint/suspicious/noMisleadingCharacterClass: every member is a mark, matched one by one on purpose.
  /[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g;

/**
 * Text folded for in-app filtering, so a match ignores case, accents and
 * compatibility forms: `espana` finds `España`, and `𝐅𝐚𝐜𝐮` is `facu`. Fold BOTH
 * sides. Decomposes before lower-casing (`𝐃` has no lower case until it is `D`)
 * and recomposes, so a term cannot match part of a Hangul syllable or a voiced
 * kana.
 */
export function foldSearchText(value: string): string {
  return value.normalize('NFKD').replace(SEARCH_IGNORED_MARKS, '').toLowerCase().normalize('NFC');
}
