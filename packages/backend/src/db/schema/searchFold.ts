/**
 * The ONE text folding Mention's substring searches compare through, so that
 * "facu diaz" finds "Facu Díaz" and the other way round.
 *
 * The folding itself is the SQL function `mention_search_fold`, defined by
 * `drizzle/0143`: NFKD (so fullwidth and mathematical letters become plain
 * ones), drop the combining marks that are accents or vowel points (Latin,
 * Greek, Cyrillic, Hebrew, Arabic — NOT the kana voicing marks or the Indic and
 * Thai vowel signs, which tell words apart), lower-case, NFC (so Hangul and
 * kana are whole characters again). Letters Unicode does not decompose (`ø`,
 * `ł`, `đ`, `ß`) stay themselves. Unicode normalization is quadratic and cannot
 * be interrupted, so the function folds a long text in short pieces.
 *
 * It lives in the database because index expressions are built on it and both
 * sides of a comparison must go through the very same definition. It is called
 * from here and nowhere else.
 *
 * Changing what it returns leaves every index built on it silently stale:
 * ship a new function and new indexes instead of replacing its body.
 */

import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/** `value`, folded for search. A string is bound as a parameter. */
export function searchFoldSql(value: SQLWrapper | string): SQL {
  return sql`mention_search_fold(${value})`;
}
