/**
 * Mention's substring searches ignore case, accents and compatibility forms:
 * "facu diaz" finds "Facu Díaz", and the other way round.
 *
 * Asserted against real Postgres because the folding is a SQL function
 * (`drizzle/0143`): its character class, its Unicode normalization and the
 * `LIKE` escaping that runs after it exist nowhere a unit test could see them.
 * Which index serves each predicate is `searchIndexes.test.ts`'s subject.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { and, inArray, sql, type SQL } from 'drizzle-orm';

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { customFeeds } from '../../db/schema/feeds';
import { accountLists, starterPacks } from '../../db/schema/lists';
import { searchFoldSql } from '../../db/schema/searchFold';
import {
  accountListSearchPredicate,
  customFeedSearchPredicate,
  foldedContains,
  SEARCH_TERM_MAX_LENGTH,
  starterPackSearchPredicate,
} from '../../utils/searchPredicates';

let db: Database;

/** Scopes every row of this run, so other files' rows can never match. */
const owner = `accent-search-${randomUUID()}`;

beforeAll(async () => {
  db = await connectPostgres();
});

afterAll(async () => {
  await db.delete(accountLists).where(inArray(accountLists.ownerOxyUserId, [owner]));
  await db.delete(starterPacks).where(inArray(starterPacks.ownerOxyUserId, [owner]));
  await db.delete(customFeeds).where(inArray(customFeeds.ownerOxyUserId, [owner]));
  await closePostgres();
});

async function fold(value: string): Promise<string> {
  const rows = await db.execute<{ folded: string }>(sql`select ${searchFoldSql(value)} as folded`);
  return rows[0].folded;
}

/** Whether `term` is found in `text`, through the shared matcher. */
async function contains(text: string, term: string): Promise<boolean> {
  const rows = await db.execute<{ found: boolean | null }>(
    sql`select ${foldedContains(sql`${text}::text`, term)} as found`,
  );
  return rows[0].found === true;
}

describe('mention_search_fold', () => {
  const cases: ReadonlyArray<[name: string, input: string, expected: string]> = [
    ['accents and case', 'Facu DÍAZ', 'facu diaz'],
    ['already decomposed accents', 'Di\u0301az', 'diaz'],
    ['tildes, diaereses and cedillas', 'Año Pingüino Façade', 'ano pinguino facade'],
    ['a dotted capital I', 'İstanbul', 'istanbul'],
    ['fullwidth letters', 'ＦＡＣＵ\u3000ｄíａｚ', 'facu diaz'],
    ['mathematical letters, which have no lower case', '𝐅𝐚𝐜𝐮 𝔇𝔦𝔞𝔷', 'facu diaz'],
    ['ligatures', 'ﬁesta', 'fiesta'],
    ['Greek tonos', 'Αθήνα', 'αθηνα'],
    ['Arabic vowel points', 'مُحَمَّد', 'محمد'],
    ['Hebrew vowel points', 'שָׁלוֹם', 'שלום'],
    // Marks that tell words apart stay, and characters come back composed.
    ['kana voicing marks', 'がぎぐ', 'がぎぐ'],
    ['Hangul syllables', '한글', '한글'],
    ['Devanagari vowel signs', 'हिन्दी', 'हिन्दी'],
    ['Thai vowel and tone marks', 'ผู้ใช้', 'ผู้ใช้'],
  ];

  for (const [name, input, expected] of cases) {
    it(`folds ${name}`, async () => {
      expect(await fold(input)).toBe(expected);
    });
  }

  it('passes NULL through', async () => {
    const rows = await db.execute<{ folded: string | null }>(
      sql`select mention_search_fold(null) as folded`,
    );
    expect(rows[0].folded).toBeNull();
  });

  it('does not let a term match part of a composed character', async () => {
    expect(await contains('がっこう', 'か')).toBe(false);
    expect(await contains('한글', '하')).toBe(false);
  });
});

describe('foldedContains — a term is text, never a pattern', () => {
  // The fullwidth forms fold INTO `%`, `_` and `\`, so escaping the raw term
  // would leave them live.
  const wildcards: ReadonlyArray<[name: string, term: string, literal: string]> = [
    ['%', 'a%b', 'a%b'],
    ['_', 'a_b', 'a_b'],
    ['a backslash', 'a\\b', 'a\\b'],
    ['a fullwidth %', 'a％b', 'a%b'],
    ['a small %', 'a﹪b', 'a%b'],
    ['a fullwidth _', 'a＿b', 'a_b'],
    ['a fullwidth backslash', 'a＼b', 'a\\b'],
  ];

  for (const [name, term, literal] of wildcards) {
    it(`reads ${name} literally`, async () => {
      expect(await contains(`x ${literal} y`, term)).toBe(true);
      expect(await contains('x aZb y', term)).toBe(false);
    });
  }

  it('does not widen a lone wildcard to every row', async () => {
    for (const term of ['%', '％', '_', '＿']) {
      expect(await contains('plain text', term)).toBe(false);
    }
  });

  it('matches nothing for a term that folds to nothing', async () => {
    // A combining mark alone, and a spacing accent that decomposes to a space.
    for (const term of ['\u0301', '\u00b4', '\u0301\u0308', '\u00a8']) {
      expect(await contains('two words', term)).toBe(false);
    }
  });
});

/**
 * `normalize` reorders a run of combining marks in O(n^2) and cannot be
 * interrupted, so no input may reach it whole. Folded whole, the long inputs
 * here take tens of seconds each and the test times out.
 */
describe('mention_search_fold — long text is folded in pieces', () => {
  /** Alternating canonical classes (Thai 103 and 107), the reordering worst case; both are kept. */
  const keptMarks = '\u0e38\u0e48'.repeat(100_000);
  /** The same worst case with marks the folding drops (classes 230 and 220). */
  const droppedMarks = '\u0301\u0316'.repeat(100_000);

  it('folds a huge run of dropped marks', async () => {
    expect(await fold(`a${droppedMarks}b`)).toBe('ab');
  });

  it('folds a huge run of kept marks', async () => {
    expect((await fold(`a${keptMarks}`)).length).toBe(keptMarks.length + 1);
  });

  it('folds long text exactly as it folds short text, wherever the pieces fall', async () => {
    // 11 characters, so successive pieces of 255 cut it at every offset; the
    // newline pins that a piece boundary and a line break lose nothing.
    const unit = 'Fácu Díaz\n𝐃';
    expect(await fold(unit.repeat(500))).toBe('facu diaz\nd'.repeat(500));
  });

  it('drops an accent stored apart from its letter across a piece boundary', async () => {
    expect(await fold(`${'x'.repeat(254)}e\u0301${'y'.repeat(1_000)}`)).toBe(
      `${'x'.repeat(254)}e${'y'.repeat(1_000)}`,
    );
  });

  it('keeps the empty string empty', async () => {
    expect(await fold('')).toBe('');
  });
});

describe('foldedContains — the term is bounded', () => {
  it('matches a longer term on its beginning', async () => {
    const head = 'a'.repeat(SEARCH_TERM_MAX_LENGTH);
    expect(await contains(`x ${head} y`, `${head}zzz`)).toBe(true);
    expect(await contains(`x ${head.slice(1)} y`, `${head}zzz`)).toBe(false);
  });

  it('answers a huge term of combining marks', async () => {
    expect(await contains('two words', `two${'\u0301\u0316'.repeat(100_000)}`)).toBe(true);
  });
});

/** Seed rows, then answer which of them a predicate selects. */
async function matching(
  table: typeof accountLists | typeof starterPacks | typeof customFeeds,
  ids: string[],
  predicate: SQL,
): Promise<string[]> {
  const rows = await db
    .select({ id: table.id })
    .from(table)
    .where(and(inArray(table.id, ids), predicate));
  return rows.map((row) => row.id).sort();
}

describe('accountListSearchPredicate', () => {
  it('matches accented text with a plain term and the reverse, on both columns', async () => {
    const [accented, plain, described] = await db
      .insert(accountLists)
      .values([
        { ownerOxyUserId: owner, title: 'Facu Díaz' },
        { ownerOxyUserId: owner, title: 'facu diaz fans' },
        { ownerOxyUserId: owner, title: 'Comedy', description: 'Con 𝐅𝐚𝐜𝐮 𝐃í𝐚𝐳' },
      ])
      .returning({ id: accountLists.id });
    const ids = [accented.id, plain.id, described.id];

    for (const term of ['facu diaz', 'FACU DÍAZ', 'ｆａｃｕ díaz']) {
      expect(await matching(accountLists, ids, accountListSearchPredicate(term))).toEqual(
        [...ids].sort(),
      );
    }
  });

  it('does not match across the title/description boundary', async () => {
    const [row] = await db
      .insert(accountLists)
      .values({ ownerOxyUserId: owner, title: 'Álice', description: 'Bób' })
      .returning({ id: accountLists.id });

    expect(await matching(accountLists, [row.id], accountListSearchPredicate('alice bob'))).toEqual(
      [],
    );
    expect(await matching(accountLists, [row.id], accountListSearchPredicate('bob'))).toEqual([
      row.id,
    ]);
  });
});

describe('starterPackSearchPredicate', () => {
  it('matches accented text with a plain term and the reverse, on both columns', async () => {
    const [named, described, other] = await db
      .insert(starterPacks)
      .values([
        { ownerOxyUserId: owner, name: 'Periodístas' },
        { ownerOxyUserId: owner, name: 'Pack', description: 'periodistas independientes' },
        { ownerOxyUserId: owner, name: 'Cocina' },
      ])
      .returning({ id: starterPacks.id });
    const ids = [named.id, described.id, other.id];

    for (const term of ['periodistas', 'PERIODÍSTAS']) {
      expect(await matching(starterPacks, ids, starterPackSearchPredicate(term))).toEqual(
        [named.id, described.id].sort(),
      );
    }
  });
});

describe('customFeedSearchPredicate', () => {
  it('matches title, description and any keyword, ignoring accents', async () => {
    const [titled, described, keyworded, other] = await db
      .insert(customFeeds)
      .values([
        { ownerOxyUserId: owner, title: 'Fútbol' },
        { ownerOxyUserId: owner, title: 'Deportes', description: 'todo el futbol' },
        { ownerOxyUserId: owner, title: 'Varios', keywords: ['cine', 'FÚTBOL sala'] },
        { ownerOxyUserId: owner, title: 'Cocina', keywords: ['recetas'] },
      ])
      .returning({ id: customFeeds.id });
    const ids = [titled.id, described.id, keyworded.id, other.id];

    for (const term of ['futbol', 'Fútbol']) {
      expect(await matching(customFeeds, ids, customFeedSearchPredicate(term))).toEqual(
        [titled.id, described.id, keyworded.id].sort(),
      );
    }
  });

  it('does not match across two keywords', async () => {
    const [row] = await db
      .insert(customFeeds)
      .values({ ownerOxyUserId: owner, title: 'Untitled', keywords: ['uno', 'dos'] })
      .returning({ id: customFeeds.id });

    expect(await matching(customFeeds, [row.id], customFeedSearchPredicate('uno dos'))).toEqual([]);
  });
});
