/**
 * Every write of `post_content_variants.body` goes through `variantBodyColumns` (`db/posts/variantBody.ts`), which
 * writes the body's facets with it, so a read can trust `body_facets`. A write of `body` anywhere else — a drizzle
 * `update`/`insert` that names the column by hand, or raw SQL — would leave facets pointing into text that is gone.
 * This reads the source, so the next one-shot repair script cannot slip past it.
 */
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(import.meta.dir, '..', '..');

/** The modules allowed to name the columns themselves: the one write path, and the backfill that fills facets alone. */
const OWNERS = new Set(['db/posts/variantBody.ts', 'scripts/backfillBodyFacets.ts']);

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== '__tests__' && name !== 'node_modules') out.push(...sources(path));
    } else if (name.endsWith('.ts')) {
      out.push(path);
    }
  }
  return out;
}

/** The argument of the call opening at `open` (the index of its `(`), brackets balanced. */
function argumentAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(' || c === '{' || c === '[') depth += 1;
    if (c === ')' || c === '}' || c === ']') depth -= 1;
    if (depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

const NAMES_BODY = /\bbody\b(?!Facets)/;
const NAMES_FACETS = /\bbodyFacets\b/;

/** Each write of a variant's `body` or `body_facets` in `text` that does not go through `variantBodyColumns`. */
export function strayVariantBodyWrites(text: string): string[] {
  const found: string[] = [];
  for (const [call, method] of [
    ['.update(postContentVariants)', '.set('],
    ['.insert(postContentVariants)', '.values('],
  ] as const) {
    let at = text.indexOf(call);
    while (at !== -1) {
      const open = text.indexOf(method, at + call.length);
      if (open !== -1) {
        const arg = argumentAt(text, open + method.length - 1);
        const writes = NAMES_BODY.test(arg) || NAMES_FACETS.test(arg);
        if (writes && !arg.includes('variantBodyColumns('))
          found.push(`${call}${method}${arg.slice(0, 80)}`);
      }
      at = text.indexOf(call, at + call.length);
    }
  }
  for (const match of text.matchAll(
    /update\s+"?post_content_variants"?[\s\S]{0,400}?\bset\b([\s\S]{0,400}?)(?:\bwhere\b|;|`)/gi,
  )) {
    if (/\bbody(_facets)?\s*=/i.test(match[1])) found.push(match[0].slice(0, 80));
  }
  return found;
}

describe('writes of a variant body', () => {
  it('all go through variantBodyColumns', () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      const rel = relative(SRC, file);
      if (OWNERS.has(rel)) continue;
      for (const write of strayVariantBodyWrites(readFileSync(file, 'utf8')))
        offenders.push(`${rel}: ${write}`);
    }
    expect(
      offenders,
      'write the body with variantBodyColumns(body) (db/posts/variantBody.ts)',
    ).toEqual([]);
  });

  it('catches a body written by hand, in drizzle or in SQL, and lets the one write path through', () => {
    expect(
      strayVariantBodyWrites('await tx.update(postContentVariants).set({ body: next }).where(x)'),
    ).toHaveLength(1);
    expect(
      strayVariantBodyWrites('await tx.update(postContentVariants).set({ body }).where(x)'),
    ).toHaveLength(1);
    expect(
      strayVariantBodyWrites('tx.insert(postContentVariants).values({ id, body: v.text })'),
    ).toHaveLength(1);
    expect(
      strayVariantBodyWrites('db.update(postContentVariants).set({ bodyFacets: [] })'),
    ).toHaveLength(1);
    expect(
      strayVariantBodyWrites('sql`update post_content_variants v set body = ${x} where id = 1`'),
    ).toHaveLength(1);
    expect(
      strayVariantBodyWrites(
        'await tx.update(postContentVariants).set(variantBodyColumns(next)).where(x)',
      ),
    ).toEqual([]);
    expect(
      strayVariantBodyWrites(
        'tx.insert(postContentVariants).values({ id, ...variantBodyColumns(t) })',
      ),
    ).toEqual([]);
    expect(
      strayVariantBodyWrites('db.update(postContentVariants).set({ position: index })'),
    ).toEqual([]);
    expect(
      strayVariantBodyWrites(
        'sql`update post_content_variants v set post_created_at = p.created_at from posts p`',
      ),
    ).toEqual([]);
  });
});
