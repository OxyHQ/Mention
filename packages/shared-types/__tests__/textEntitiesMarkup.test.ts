/**
 * The scanner skips markup openers that can never close, which keeps it linear.
 * What it finds must be exactly what the pattern alone finds.
 */

import { linkFromMatch } from '@clarity.surf/sdk/links';
import { describe, expect, it } from 'bun:test';

import {
  createTextEntityPattern,
  type ScanTextEntitiesOptions,
  scanTextEntities,
} from '../src/textEntities';

type Found = [kind: string, start: number, value: string, label?: string];

const trimmed = (handle: string): string => handle.replace(/[.-]+$/, '');

/** The pattern run directly over the text as written: the reference. */
function byPatternAlone(text: string, options: ScanTextEntitiesOptions): Found[] {
  const wanted = options.kinds ? new Set<string>(options.kinds) : null;
  const found: Found[] = [];
  for (const match of text.matchAll(createTextEntityPattern(options))) {
    const g: Record<string, string | undefined> = match.groups ?? {};
    const start = (match.index ?? 0) + (g.boundary?.length ?? 0);
    let entity: Found | undefined;
    if (g.mdTarget !== undefined) entity = ['mentionDisplay', start, g.mdTarget, g.mdLabel];
    else if (g.mentionId !== undefined) entity = ['mentionPlaceholder', start, g.mentionId];
    else if (g.linkUrl !== undefined || g.linkDomain !== undefined) {
      // Clarity's link pattern: a bare domain starts past its boundary, and one whose last label is no TLD is no link.
      const link = linkFromMatch(g);
      if (link) entity = ['url', (match.index ?? 0) + link.offset, link.value];
    } else if (g.fedLocal !== undefined && g.fedDomain !== undefined) {
      const domain = trimmed(g.fedDomain);
      if (domain.includes('.')) entity = ['federatedHandle', start, `${g.fedLocal}@${domain}`];
    } else if (g.handle !== undefined) {
      if (trimmed(g.handle)) entity = ['bareHandle', start, trimmed(g.handle)];
    } else if (g.hashtag !== undefined) entity = ['hashtag', start, g.hashtag];
    else if (g.cashtag !== undefined) entity = ['cashtag', start, g.cashtag];
    else if (g.signedCashtag !== undefined) entity = ['cashtag', start, g.signedCashtag.slice(1)];
    if (entity && (!wanted || wanted.has(entity[0]))) found.push(entity);
  }
  return found;
}

const scanned = (text: string, options: ScanTextEntitiesOptions): Found[] =>
  scanTextEntities(text, options).map((entity) =>
    entity.kind === 'mentionDisplay'
      ? [entity.kind, entity.start, entity.value, entity.label]
      : [entity.kind, entity.start, entity.value],
  );

const OPTION_SETS: ScanTextEntitiesOptions[] = [
  {},
  { urlTerminator: 'html', bareWww: false },
  { kinds: ['url'] },
  { kinds: ['hashtag', 'bareHandle'] },
  { kinds: ['mentionPlaceholder', 'mentionDisplay'] },
];

const PIECES = [
  '[@',
  '[@',
  '[mention:',
  '[mention:',
  '](',
  ']',
  ')',
  '[',
  '(',
  '@',
  '#',
  '$A',
  '⊜FAIR',
  ' ',
  '\n',
  ' ',
  'a',
  'b1',
  'é',
  '𝒜',
  '🔥',
  '.',
  '-',
  '_',
  '{',
  '}',
  '<',
  'http://',
  'www.',
  '.com',
];

/** Deterministic, so a failure names a text anyone can rerun. */
function texts(count: number): string[] {
  let seed = 0x2545f491;
  const next = (bound: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * bound);
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: next(24) }, () => PIECES[next(PIECES.length)]).join(''),
  );
}

describe('markup openers that never close', () => {
  it.each([
    '[@foo',
    '[@foo #tag https://example.com/[@x',
    'https://example.com/?q=[mention:',
    '[@a[@b](c) [@] [@](x) [@a]() [@a](',
    '[@ [@a](b[@c) [@d]',
    '[mention:[mention:abc] [mention:] [mention:a b]',
    '[@x [mention:y](z)',
    '[[@a](b)',
  ])('changes nothing found in %j', (text) => {
    for (const options of OPTION_SETS) {
      expect(scanned(text, options)).toEqual(byPatternAlone(text, options));
    }
  });

  it('changes nothing found in thousands of mixed texts', () => {
    const seen = new Set<string>();
    for (const text of texts(20_000)) {
      for (const options of OPTION_SETS) {
        const expected = byPatternAlone(text, options);
        for (const [kind] of expected) seen.add(kind);
        expect({ text, found: scanned(text, options) }).toEqual({ text, found: expected });
      }
    }
    // The generator reaches every kind, so no comparison above passed by finding nothing.
    expect(seen.size).toBe(7);
  });

  it('reports the written bracket, never the one it matched against', () => {
    const [url] = scanTextEntities('https://example.com/[@x');
    expect(url?.raw).toBe('https://example.com/[@x');
    expect(url?.value).toBe('https://example.com/[@x');
    const [mention] = scanTextEntities('[@a [mention: b](c[@d)');
    expect(mention).toMatchObject({ label: 'a [mention: b', value: 'c[@d' });
  });

  it('scans a long body of unfinished markup in linear time', () => {
    const bodies = ['[@', '[mention:', '[@a](', '[@a]', '[@漢[', '[mention:a['].map((unit) =>
      unit.repeat(Math.ceil(300_000 / unit.length)),
    );
    const started = performance.now();
    for (const body of bodies) scanTextEntities(body);
    // Milliseconds when linear; far past this bound otherwise.
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
