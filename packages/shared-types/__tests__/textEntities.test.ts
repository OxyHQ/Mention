import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  countTextEntities,
  createTextEntityPattern,
  qualifyBareHandles,
  scanTextEntities,
  stripTextEntities,
  postTextFromStored,
  storedFacetsHaveLink,
  toPostText,
  toStoredFacets,
  toOpenableUrl,
  trimUrlTrailingPunctuation,
  type TextEntity,
} from '../src/textEntities';

/** The kinds found, in order — the shape most assertions here care about. */
const kinds = (text: string, options = {}): string[] =>
  scanTextEntities(text, options).map((entity) => entity.kind);

/** The payloads found, in order. */
const values = (text: string, options = {}): string[] =>
  scanTextEntities(text, options).map((entity) => entity.value);

// --- hashtags: the bug this whole change exists for --------------------------

describe('hashtag', () => {
  it('links #BundesländerTurnier whole', () => {
    const [entity] = scanTextEntities('#BundesländerTurnier');
    expect(entity.kind).toBe('hashtag');
    expect(entity.value).toBe('BundesländerTurnier');
    expect(entity.raw).toBe('#BundesländerTurnier');
    expect(entity.end).toBe('#BundesländerTurnier'.length);
  });

  it('accepts a non-Latin script', () => {
    expect(values('#日本語 and #Привет')).toEqual(['日本語', 'Привет']);
  });

  it('keeps a Devanagari tag whole rather than cutting at its combining marks', () => {
    expect(values('#हिन्दी')).toEqual(['हिन्दी']);
  });

  it('does NOT match a tag that opens with a digit', () => {
    expect(kinds('#2026')).toEqual([]);
    expect(kinds('#1')).toEqual([]);
  });

  it('does NOT match a tag that opens with an underscore', () => {
    expect(kinds('#_private')).toEqual([]);
  });

  it('does NOT match emoji, which are symbols rather than letters', () => {
    expect(kinds('#🔥')).toEqual([]);
  });

  it('does not open a tag on a # inside a word, in any script', () => {
    // With the old ASCII boundary these two disagreed: `é` was "not a word
    // character", so `#Café#Bar` matched while `#Cafe#Bar` did not.
    expect(values('#Café#Bar')).toEqual(['Café#Bar'.slice(0, 4)]);
    expect(values('#Cafe#Bar')).toEqual(['Cafe#Bar'.slice(0, 4)]);
  });

  it('opens a tag at the very start of the text', () => {
    expect(values('#first tag')).toEqual(['first']);
  });
});

// --- precedence: the reason this is a scanner and not a bag of sources -------

describe('precedence', () => {
  it('a #fragment inside a URL belongs to the URL, not to a hashtag', () => {
    expect(kinds('see https://example.com/page#anchor now')).toEqual(['url']);
  });

  it('a $ inside a URL does not open a cashtag', () => {
    expect(kinds('https://example.com/a$AAPL')).toEqual(['url']);
  });

  it('turning a kind OFF does not let a lower-precedence kind claim its text', () => {
    // The filter applies AFTER precedence is decided, so dropping `url` must not
    // resurrect the `#anchor` inside it.
    expect(kinds('https://example.com/page#anchor', { kinds: ['hashtag'] })).toEqual([]);
  });

  it('puts the markup alternatives ahead of the sigil group', () => {
    // The ONE step of the assembly order that is load-bearing, asserted by name
    // so a reorder produces a failure that explains itself rather than a scatter
    // of unrelated reds.
    //
    // `[` is not a word character, so it is a legal leading boundary for a
    // sigil: the sigil group can match `@Ada` at the very same index 0 where
    // `[@Ada](ada)` starts, and whichever alternative is written first wins. Put
    // the sigil group first and every hydrated mention degrades to a bare handle
    // carrying the display NAME instead of a link to the account.
    const source = createTextEntityPattern().source;
    expect(source.indexOf('?<mdLabel>')).toBeLessThan(source.indexOf('?<handle>'));
    expect(source.indexOf('?<mentionId>')).toBeLessThan(source.indexOf('?<handle>'));

    // The behaviour that order buys.
    expect(scanTextEntities('[@Ada](ada)').map((entity) => entity.kind)).toEqual([
      'mentionDisplay',
    ]);
  });

  it('a mention target that looks like a URL stays part of the mention', () => {
    const found = scanTextEntities('[@Bob](https://example.com/bob)');
    expect(found.map((e) => e.kind)).toEqual(['mentionDisplay']);
    expect(found[0].value).toBe('https://example.com/bob');
  });
});

// --- mention forms -----------------------------------------------------------

describe('mention placeholder', () => {
  it('captures the id', () => {
    const [entity] = scanTextEntities('hi [mention:abc123] there');
    expect(entity.kind).toBe('mentionPlaceholder');
    expect(entity.value).toBe('abc123');
    expect(entity.raw).toBe('[mention:abc123]');
  });

  it('rejects an id containing whitespace', () => {
    // The two definitions that used to exist disagreed here. An id never
    // contains whitespace, and the loose form let a hand-typed placeholder be
    // consumed by the federation linkifier while being unable to reconcile
    // against any authorized id.
    expect(kinds('[mention:foo bar]')).toEqual([]);
  });
});

describe('mention display', () => {
  it('splits the label from the target', () => {
    const [entity] = scanTextEntities('hi [@Ada Lovelace](ada) there');
    expect(entity.kind).toBe('mentionDisplay');
    expect(entity.label).toBe('Ada Lovelace');
    expect(entity.value).toBe('ada');
  });

  it('handles a federated handle target', () => {
    const [entity] = scanTextEntities('[@Bob](bob@remote.social)');
    expect(entity.value).toBe('bob@remote.social');
  });

  it('leaves a plain markdown link alone — it is not a mention', () => {
    expect(kinds('[a label](https://example.com)')).toEqual(['url']);
  });
});

// --- URLs --------------------------------------------------------------------

describe('url', () => {
  it('matches a bare www. form by default', () => {
    expect(values('visit www.example.com today')).toEqual(['www.example.com']);
  });

  it('does not match a bare www. form when bareWww is off', () => {
    expect(kinds('visit www.example.com today', { bareWww: false })).toEqual([]);
    expect(values('visit https://example.com', { bareWww: false })).toEqual([
      'https://example.com',
    ]);
  });

  it('runs to whitespace by default, swallowing a following tag', () => {
    expect(values('https://example.com/a<br>')).toEqual(['https://example.com/a<br>']);
  });

  it('stops at < in html mode', () => {
    expect(values('https://example.com/a<br>', { urlTerminator: 'html' })).toEqual([
      'https://example.com/a',
    ]);
  });
});

describe('trimUrlTrailingPunctuation', () => {
  it('gives a sentence-ending full stop back to the sentence', () => {
    expect(trimUrlTrailingPunctuation('https://x.com.')).toEqual({
      url: 'https://x.com',
      trailing: '.',
    });
  });

  it('trims an unbalanced closing paren', () => {
    expect(trimUrlTrailingPunctuation('https://z.com)').url).toBe('https://z.com');
  });

  it('keeps a BALANCED closing paren, which belongs to the URL', () => {
    const raw = 'https://en.wikipedia.org/wiki/Foo_(disambiguation)';
    expect(trimUrlTrailingPunctuation(raw)).toEqual({ url: raw, trailing: '' });
  });

  it('keeps the balanced bracket closing an IPv6 host', () => {
    // The frontend used to trim `]` unconditionally, which truncates this to
    // `http://[::1` — a URL that no longer parses.
    expect(trimUrlTrailingPunctuation('http://[::1]')).toEqual({
      url: 'http://[::1]',
      trailing: '',
    });
    expect(() => new URL(trimUrlTrailingPunctuation('http://[::1]').url)).not.toThrow();
  });

  it('trims an unbalanced closing bracket', () => {
    expect(trimUrlTrailingPunctuation('https://x.com]').url).toBe('https://x.com');
  });

  it('trims a trailing quote', () => {
    expect(trimUrlTrailingPunctuation('https://x.com"').url).toBe('https://x.com');
  });
});

describe('toOpenableUrl', () => {
  it('leaves a scheme-bearing URL alone', () => {
    expect(toOpenableUrl('http://x.com')).toBe('http://x.com');
    expect(toOpenableUrl('https://x.com')).toBe('https://x.com');
  });

  it('supplies https for a bare www. form', () => {
    expect(toOpenableUrl('www.x.com')).toBe('https://www.x.com');
  });

  it('does not mistake a host that merely starts with "http" for a scheme', () => {
    // The old implementation tested `startsWith('http')`, so this host was left
    // scheme-less and unopenable.
    expect(toOpenableUrl('www.httpbin.org')).toBe('https://www.httpbin.org');
    expect(toOpenableUrl('httpbin.org')).toBe('https://httpbin.org');
  });
});

// --- cashtags ----------------------------------------------------------------

describe('cashtag', () => {
  it('matches a ticker and a class suffix', () => {
    expect(values('$AAPL and $BRK.B')).toEqual(['AAPL', 'BRK.B']);
  });

  it('does not match a price or a lower-case word', () => {
    expect(kinds('$100 and $ave')).toEqual([]);
  });

  it('does not open on a $ inside a word', () => {
    expect(kinds('US$5')).toEqual([]);
  });

  it("reads a registry symbol written with its sign (⊜FAIR) as that symbol's cashtag", () => {
    const found = scanTextEntities('Paid in ⊜FAIR, not $FAIR');
    expect(found.map((entity) => [entity.kind, entity.raw, entity.value])).toEqual([
      ['cashtag', '⊜FAIR', 'FAIR'],
      ['cashtag', '$FAIR', 'FAIR'],
    ]);
  });

  it('opens no cashtag on a sign before another symbol, inside a word or before a longer word', () => {
    expect(kinds('⊜AAPL a⊜FAIR ⊜FAIRX')).toEqual([]);
  });

  it('stores ⊜FAIR as the FAIR cashtag facet, as $FAIR is', () => {
    expect(toStoredFacets('⊜FAIR up')).toEqual([
      { type: 'cashtag', start: 0, end: 5, tag: 'FAIR' },
    ]);
    expect(toPostText('⊜FAIR up').facets).toEqual([
      { type: 'cashtag', start: 0, end: 5, tag: 'FAIR' },
    ]);
  });
});

// --- bare handles -----------------------------------------------------------

describe('bareHandle', () => {
  it('matches a handle typed into prose', () => {
    expect(values('hi @alice there', { kinds: ['bareHandle'] })).toEqual(['alice']);
  });

  it('matches at the very start of the text', () => {
    expect(values('@alice speaks', { kinds: ['bareHandle'] })).toEqual(['alice']);
  });

  /**
   * `.` and `-` are IN the handle class because a handle can contain them, but
   * it cannot END with one — and prose puts a full stop straight after a handle
   * constantly. Seen live in a synced profile bio: "Now building
   * @thinkymachines. Previously CTO @openai" yielded the handle
   * `thinkymachines.`, sentence punctuation and all, which every consumer then
   * linkified, stored or qualified as if somebody had typed it.
   */
  it('does not take the sentence punctuation that follows a handle', () => {
    expect(
      values('Now building @thinkymachines. Previously CTO @openai', { kinds: ['bareHandle'] }),
    ).toEqual(['thinkymachines', 'openai']);
    expect(values('@other- and @name.', { kinds: ['bareHandle'] })).toEqual(['other', 'name']);
  });

  /**
   * The other half, and the reason this is a trailing-only trim rather than
   * dropping `.` from the class: an atproto handle IS a dotted DNS name, so a
   * rule that removed interior dots would break every Bluesky handle we hold.
   */
  it('keeps the dots INSIDE a handle that legitimately has them', () => {
    expect(values('@alice.bsky.social posts', { kinds: ['bareHandle'] })).toEqual([
      'alice.bsky.social',
    ]);
    expect(values('@some-name here', { kinds: ['bareHandle'] })).toEqual(['some-name']);
  });

  it('yields nothing for a sigil followed only by punctuation', () => {
    expect(values('@... nothing', { kinds: ['bareHandle'] })).toEqual([]);
    expect(values('@-', { kinds: ['bareHandle'] })).toEqual([]);
  });

  it('trims a long punctuation suffix without changing the handle span', () => {
    const punctuation = '.-'.repeat(10_000);
    const [entity] = scanTextEntities(`@alice${punctuation} next`, { kinds: ['bareHandle'] });
    expect(entity.value).toBe('alice');
    expect(entity.raw).toBe('@alice');
    expect(entity.end).toBe(6);
  });

  /**
   * `raw`/`start`/`end` describe the span a caller REPLACES, so a trim that
   * shortened the value while leaving the span long would make every rewrite
   * eat the following character. Asserted directly because the failure would
   * show up as corrupted text at a call site, not here.
   */
  it('reports a span that covers exactly the trimmed handle', () => {
    const text = 'Now building @thinkymachines. Previously';
    const [entity] = scanTextEntities(text, { kinds: ['bareHandle'] });
    expect(text.slice(entity.start, entity.end)).toBe('@thinkymachines');
    expect(entity.raw).toBe('@thinkymachines');
  });

  it('does NOT swallow an email-shaped someone@instance.tld', () => {
    // The hazard `termExtraction` documents: the local part is a continuation
    // character, so no handle opens at that `@`. Left unguarded, trending
    // harvested this instance's own domain out of `@someone@mention.earth`.
    expect(kinds('someone@instance.tld')).toEqual([]);
    expect(kinds('mail someone@instance.tld now')).toEqual([]);
    expect(kinds('foo.bar@instance.tld')).toEqual([]);
  });

  it('yields the WHOLE two-part handle, not just its local part', () => {
    // This used to assert `['user']`, and that was a real defect rather than a
    // neutral choice: a profile bio reading "building cool stuff @expo@x.com"
    // linkified `@expo` alone, which names the LOCAL account of that name — a
    // link to the wrong person, in a bio, silently.
    //
    // `federatedHandle` is its own kind ahead of `bareHandle` in the pattern, so
    // the two-part form wins at the index where both could match.
    expect(values('hi @user@host.tld')).toEqual(['user@host.tld']);
    expect(kinds('hi @user@host.tld')).toEqual(['federatedHandle']);
  });

  /**
   * `termExtraction` is unaffected and must stay so: it scans with
   * `kinds: ['url']` only, and does its own handle stripping — the strip whose
   * ORDER is incident-documented, after trending once harvested this instance's
   * own domain out of `@someone@mention.earth`. Asserted here because that
   * incident is the reason this two-part form was left alone for so long, and
   * the next person to read that comment should not have to re-derive whether
   * this change reopened it.
   */
  it('leaves a url-only scan seeing no handles at all', () => {
    expect(kinds('@someone@mention.earth posts', { kinds: ['url'] })).toEqual([]);
  });

  it('keeps a non-Latin handle whole rather than cutting at a combining mark', () => {
    expect(values('@हिन्दी', { kinds: ['bareHandle'] })).toEqual(['हिन्दी']);
  });

  it('loses to a URL, so a path segment is not read as a handle', () => {
    expect(kinds('https://x.com/@alice')).toEqual(['url']);
  });

  it('loses to the display-mention markup', () => {
    expect(kinds('[@Ada](ada)')).toEqual(['mentionDisplay']);
  });
});

// --- spans -------------------------------------------------------------------

describe('spans', () => {
  it('start/end bracket the entity itself, excluding the preceding boundary', () => {
    const text = 'hello #tag world';
    const [entity] = scanTextEntities(text);
    expect(text.slice(entity.start, entity.end)).toBe('#tag');
    expect(entity.raw).toBe('#tag');
  });

  it('partitions a mixed body so the plain runs can be rebuilt exactly', () => {
    const text = 'hi [@Ada](ada) see https://x.com about #tag and $AAPL';
    let cursor = 0;
    let rebuilt = '';
    for (const entity of scanTextEntities(text)) {
      rebuilt += text.slice(cursor, entity.start) + entity.raw;
      cursor = entity.end;
    }
    rebuilt += text.slice(cursor);
    expect(rebuilt).toBe(text);
  });

  it('finds every kind in one ordered pass', () => {
    expect(kinds('[@Ada](ada) [mention:x1] https://x.com @bob #tag $AAPL')).toEqual([
      'mentionDisplay',
      'mentionPlaceholder',
      'url',
      'bareHandle',
      'hashtag',
      'cashtag',
    ]);
  });
});

// --- strip / count -----------------------------------------------------------

describe('stripTextEntities', () => {
  it('replaces entities with a space so neighbouring words do not fuse', () => {
    // Deleting outright would leave `alphabeta` — one token nobody wrote.
    expect(stripTextEntities('alpha #tag beta', { kinds: ['hashtag'] })).toBe('alpha   beta');
  });

  it('leaves a non-hashtag # run in place as prose', () => {
    expect(stripTextEntities('ran #2026 miles', { kinds: ['hashtag'] })).toBe('ran #2026 miles');
  });

  it('honours a custom replacement', () => {
    expect(stripTextEntities('a #tag b', { kinds: ['hashtag'], replacement: '' })).toBe('a  b');
  });
});

describe('countTextEntities', () => {
  it('tallies by kind', () => {
    const found = scanTextEntities('#a #b https://x.com');
    expect(countTextEntities(found, 'hashtag')).toBe(2);
    expect(countTextEntities(found, 'url')).toBe(1);
    expect(countTextEntities(found, 'cashtag')).toBe(0);
  });
});

// --- misuse ------------------------------------------------------------------

describe('misuse', () => {
  it('returns nothing for empty text', () => {
    expect(scanTextEntities('')).toEqual([]);
  });

  it('throws rather than silently matching nothing when no kinds are selected', () => {
    // An empty alternation compiles to a regex that matches the empty string
    // everywhere; failing loudly is the difference between a caught mistake and
    // a scan that quietly finds no entities forever.
    expect(() => scanTextEntities('#tag', { kinds: [] })).toThrow(/selected no entity kinds/);
  });

  it('keeps partially consumed patterns private to their callers', () => {
    const first = createTextEntityPattern();
    expect(first.exec('#one #two')?.index).toBe(0);
    expect(createTextEntityPattern().lastIndex).toBe(0);
    expect(values('#one #two')).toEqual(['one', 'two']);
    expect(first.exec('#one #two')?.groups?.hashtag).toBe('two');
  });

  it('does not share lastIndex between scans', () => {
    const text = '#one #two';
    expect(values(text)).toEqual(['one', 'two']);
    expect(values(text)).toEqual(['one', 'two']);
  });
});

// --- Hermes safety (the gate) ------------------------------------------------

describe('Hermes safety', () => {
  // This module is built at module load inside the React Native bundle, and
  // Hermes has Unicode property escapes compiled OUT — every `\p{…}` atom throws
  // at RUNTIME, so one here is a crash at boot. Neither `hermesc` nor any V8 run
  // reproduces it, which is why a text scan is the check.
  const PROPERTY_ESCAPE = /\\[pP]\{/;
  const DIST = join(import.meta.dir, '..', 'dist');

  /**
   * Every BUILT file the scanner actually pulls in, followed transitively from
   * `dist/textEntities.js`.
   *
   * Walking the real closure rather than naming files: a hardcoded list keeps
   * passing when a future edit introduces a NEW dependency carrying a property
   * escape, which is precisely the hole a source grep leaves. This scans what
   * ships — `dist/`, the artefact Metro resolves for this package — so a
   * property escape anywhere the scanner can reach is caught wherever it was
   * written.
   */
  const scannerClosure = (): string[] => {
    const seen = new Set<string>();
    const queue = ['textEntities.js'];
    while (queue.length > 0) {
      const relative = queue.pop() as string;
      if (seen.has(relative)) continue;
      seen.add(relative);
      const contents = readFileSync(join(DIST, relative), 'utf8');
      for (const match of contents.matchAll(/require\("(\.[^"]+)"\)/g)) {
        queue.push(`${match[1].replace(/^\.\//, '')}.js`);
      }
    }
    return [...seen];
  };

  it('no built file the scanner reaches carries a property escape', () => {
    // This gate reads the BUILT output, so it needs one. A root `bun install`
    // builds it (`build:shared-types`), but a fresh checkout that skips that —
    // or anyone running the suite before a first build — used to get a raw
    // ENOENT from deep inside the traversal, which reads as "the gate is
    // broken" rather than "there is nothing to gate yet". Say which it is.
    expect(
      existsSync(join(DIST, 'textEntities.js')),
      'shared-types dist/ is missing — run `bun run build` before this suite',
    ).toBe(true);

    const closure = scannerClosure();

    // Vacuity floor: a traversal that silently found nothing would pass the
    // assertion below without having looked at anything.
    expect(closure.length).toBeGreaterThanOrEqual(3);
    expect(closure).toContain('hashtagRanges.generated.js');

    const offenders = closure.flatMap((relative) =>
      readFileSync(join(DIST, relative), 'utf8')
        .split('\n')
        .map((line, n) => ({ relative, line, n: n + 1 }))
        .filter(({ line }) => PROPERTY_ESCAPE.test(line))
        // Print the whole offending line, never a truncated capture group.
        .map(({ line, n }) => `${relative}:${n}: ${line.trim()}`),
    );
    expect(offenders).toEqual([]);
  });

  it('the compiled pattern contains no property escape', () => {
    // The strongest check: the exact string handed to `new RegExp`, whichever
    // file each fragment came from.
    expect(PROPERTY_ESCAPE.test(createTextEntityPattern().source)).toBe(false);
  });

  it('every option combination compiles under the u flag', () => {
    for (const urlTerminator of ['whitespace', 'html'] as const) {
      for (const bareWww of [true, false]) {
        const pattern = createTextEntityPattern({ urlTerminator, bareWww });
        expect(pattern.flags).toContain('u');
        expect(PROPERTY_ESCAPE.test(pattern.source)).toBe(false);
      }
    }
  });

  it('the shipped source writes no property-escape notation, even in prose', () => {
    // The gate is a flat text scan, so the notation is banned in comments too —
    // a gate that needs a parser to tell code from prose is one that eventually
    // gets an exception carved into it.
    const relative = 'src/textEntities.ts';
    const contents = readFileSync(join(import.meta.dir, '..', relative), 'utf8');
    const offenders = contents
      .split('\n')
      .map((line, n) => ({ line, n: n + 1 }))
      .filter(({ line }) => PROPERTY_ESCAPE.test(line))
      .map(({ n, line }) => `${relative}:${n}: ${line.trim()}`);
    expect(offenders).toEqual([]);
  });

  // WHAT THIS DOES NOT COVER, stated plainly rather than left to be assumed:
  // the APP bundle. A real `expo export --platform android` was checked and
  // carries property escapes that are NOT ours and that this can never gate —
  // zod ships `_emoji` as a string constant, and another dependency ships
  // `[\p{L}\p{N}_@]`. Both are lazily compiled rather than module-load regex
  // literals, so neither is a boot crash, but it means "zero escapes in the
  // bundle" is not an assertion anyone can hold. The closure walk above is the
  // strongest honest version: zero in everything THIS package ships.
});

// --- shape -------------------------------------------------------------------

describe('TextEntity shape', () => {
  it('carries a label only for a display mention', () => {
    const found: TextEntity[] = scanTextEntities('[@Ada](ada) #tag https://x.com');
    expect(found[0].label).toBe('Ada');
    expect(found[1].label).toBeUndefined();
    expect(found[2].label).toBeUndefined();
  });
});

/**
 * A federated actor's own words carry handles that only mean something next to
 * the network they were written on. Mira Murati's synced bio read "Now building
 * @thinkymachines. Previously CTO @openai" — both accounts on X, both rendered
 * here as if they were local names.
 */
describe('qualifyBareHandles', () => {
  it('qualifies the bare handles in a real synced bio', () => {
    expect(
      qualifyBareHandles('Now building @thinkymachines. Previously CTO @openai', 'x.com'),
    ).toBe('Now building @thinkymachines@x.com. Previously CTO @openai@x.com');
  });

  /**
   * The case that makes appending unsafe. The scanner treats a two-part handle
   * as an entity it does not own, so `@alice@mastodon.social` arrives as the
   * bare `@alice`; appending without looking would yield
   * `@alice@x.com@mastodon.social` — a handle naming nobody, written into the
   * database.
   */
  it('leaves an already-qualified handle exactly as it is', () => {
    expect(qualifyBareHandles('ping @alice@mastodon.social ok', 'x.com')).toBe(
      'ping @alice@mastodon.social ok',
    );
    expect(qualifyBareHandles('@a@b.com and @c', 'x.com')).toBe('@a@b.com and @c@x.com');
  });

  it('never touches a handle inside a URL, or an email', () => {
    expect(qualifyBareHandles('see https://x.com/@handle now', 'x.com')).toBe(
      'see https://x.com/@handle now',
    );
    expect(qualifyBareHandles('mail nate@oxy.so please', 'x.com')).toBe('mail nate@oxy.so please');
  });

  it('returns the original string when there is nothing to qualify', () => {
    const untouched = 'no handles here at all';
    expect(qualifyBareHandles(untouched, 'x.com')).toBe(untouched);
    expect(qualifyBareHandles('', 'x.com')).toBe('');
  });

  it('does nothing without a domain, rather than writing a trailing @', () => {
    expect(qualifyBareHandles('hi @alice', '')).toBe('hi @alice');
    expect(qualifyBareHandles('hi @alice', '   ')).toBe('hi @alice');
  });

  it('lower-cases the domain it appends but never the handle', () => {
    // The handle's case is the actor's own and is displayed; the domain is a
    // hostname and is not.
    expect(qualifyBareHandles('hi @OpenAI', 'X.com')).toBe('hi @OpenAI@x.com');
  });

  it('is idempotent, so a re-sync cannot stack domains', () => {
    const once = qualifyBareHandles('CTO @openai', 'x.com');
    expect(qualifyBareHandles(once, 'x.com')).toBe(once);
  });

  it('keeps the punctuation that follows a handle', () => {
    // The trailing-dot trim above is what makes this work: without it the
    // sentence's period ends up INSIDE the qualified handle.
    expect(qualifyBareHandles('building @thinkymachines. done', 'x.com')).toBe(
      'building @thinkymachines@x.com. done',
    );
  });
});

describe('federatedHandle', () => {
  it('reads the handle a synced bio actually contains', () => {
    expect(values('building cool stuff @expo@x.com 𝝠')).toEqual(['expo@x.com']);
  });

  /**
   * The precedence that matters. Both alternatives can match at the same index
   * and the first one written wins, so if `bareHandle` came first every
   * federated handle would degrade to its local part — a link to a DIFFERENT,
   * local account. Asserted on the pattern by name so a reorder fails with an
   * explanation instead of a scatter of unrelated reds.
   */
  it('is written ahead of bareHandle in the pattern', () => {
    const source = createTextEntityPattern().source;
    expect(source.indexOf('?<fedLocal>')).toBeLessThan(source.indexOf('?<handle>'));
  });

  it('still loses to a URL and never opens on an email', () => {
    expect(kinds('https://x.com/@alice@bad.tld')).toEqual(['url']);
    expect(kinds('mail someone@instance.tld now')).toEqual([]);
  });

  it('requires the domain to look like one, and falls back rather than vanishing', () => {
    // A dotless host is not a domain, so `@a@b` must not read as federated. The
    // subtlety is WHERE that is enforced: rejecting it in `classify` comes too
    // late, because the regex has already consumed the span — `@a@b` then
    // yielded NOTHING, losing the bare handle it used to produce. Requiring the
    // dot in the pattern lets the bare alternative match instead.
    //
    // One handle, not two: after `@a`, the character before the second `@` is a
    // letter, and the shared leading boundary refuses to open a handle there.
    // That is the same guard that keeps `someone@instance.tld` from matching,
    // and it is why `@b` is prose here.
    expect(kinds('@a@b')).toEqual(['bareHandle']);
    expect(values('@a@b')).toEqual(['a']);
  });

  it('gives the sentence back its full stop', () => {
    expect(values('ask @alice@mastodon.social.')).toEqual(['alice@mastodon.social']);
    const [entity] = scanTextEntities('ask @alice@mastodon.social.');
    expect(entity.raw).toBe('@alice@mastodon.social');
  });
});

describe('labelled source mentions', () => {
  const mention = '[@@leadership-forbes](https://flipboard.com/@forbes/leadership-bs0je34pz)';

  it('keeps the label and source destination together', () => {
    expect(scanTextEntities(mention)).toEqual([
      {
        kind: 'mentionDisplay',
        raw: mention,
        start: 0,
        end: mention.length,
        label: '@leadership-forbes',
        value: 'https://flipboard.com/@forbes/leadership-bs0je34pz',
      },
    ]);
  });

  it('does not extract a source mention as a preview URL or a bare handle', () => {
    expect(scanTextEntities(mention, { kinds: ['url'] })).toEqual([]);
    expect(scanTextEntities(mention, { kinds: ['bareHandle'] })).toEqual([]);
    expect(
      scanTextEntities(`${mention} https://example.org/story`, { kinds: ['url'] }).map(
        (entity) => entity.value,
      ),
    ).toEqual(['https://example.org/story']);
  });
});

// --- links are Clarity's: bare domains, and the facets the API serves ---------

describe('links from Clarity', () => {
  it('finds a bare domain whose last label is a real TLD, without the full stop after it', () => {
    const text = '…Ya disponible en mention.org.';
    const [entity] = scanTextEntities(text);
    expect(entity.kind).toBe('url');
    expect(entity.value).toBe('mention.org');
    expect(text.slice(entity.start, entity.end)).toBe('mention.org');
  });

  it('leaves emails, handles, tags and file names alone', () => {
    expect(kinds('write someone@mention.org, @alice@mastodon.social #mention.org Node.js')).toEqual(
      ['federatedHandle', 'hashtag'],
    );
  });

  it('keeps bare domains out of a scan that wants only links with a scheme', () => {
    expect(values('mention.org www.x.com https://x.com', { bareWww: false })).toEqual([
      'https://x.com',
    ]);
  });

  it('lets a URL keep its #anchor and a mention keep its markup', () => {
    expect(kinds('[@Ada](ada) mention.org/#top #tag')).toEqual([
      'mentionDisplay',
      'url',
      'hashtag',
    ]);
  });
});

describe('toPostText', () => {
  it('turns the markup into labels and points each facet into the plain text', () => {
    const { text, facets } = toPostText(
      "[@ShawnT](phaysis@mastodon.coffee) It's not smothered, see mention.org. #hash $FAIR @bob@x.social",
    );
    expect(text).toBe("ShawnT It's not smothered, see mention.org. #hash $FAIR @bob@x.social");
    const at = (i: number) => text.slice(facets[i].start, facets[i].end);
    expect(facets.map((facet) => facet.type)).toEqual([
      'mention',
      'link',
      'hashtag',
      'cashtag',
      'mention',
    ]);
    expect(at(0)).toBe('ShawnT');
    expect(facets[0].handle).toBe('phaysis@mastodon.coffee');
    expect(at(1)).toBe('mention.org');
    expect(facets[1]).toMatchObject({ url: 'https://mention.org', display: 'mention.org' });
    expect(facets[2].tag).toBe('hash');
    expect(facets[3].tag).toBe('FAIR');
    expect(facets[4].handle).toBe('bob@x.social');
  });

  it('keeps a remote mention known by its page, and shows a long link short', () => {
    const { text, facets } = toPostText(
      '[@@alice@example.social](https://example.social/@alice) https://www.example.com/a/very/long/path/to/a/page',
    );
    expect(text.startsWith('@alice@example.social https://www.example.com/')).toBe(true);
    expect(facets[0]).toMatchObject({ type: 'mention', url: 'https://example.social/@alice' });
    expect(facets[1].display).toBe('example.com/a/very/long/pat…');
  });

  it('leaves markdown-looking text that is no mention as written', () => {
    const { text, facets } = toPostText('[docs](not a link) [@](x) [@open( #ok');
    expect(text).toBe('[docs](not a link) [@](x) [@open( #ok');
    expect(facets.map((facet) => facet.type)).toEqual(['hashtag']);
  });
});

describe('stored facets', () => {
  const people: Record<string, { label: string; handle: string }> = {
    u1: { label: 'ShawnT', handle: 'phaysis@mastodon.coffee' },
    u2: { label: 'Ada', handle: 'ada' },
  };
  /** What hydration does to a stored body: each resolved placeholder becomes its markup. */
  const hydrate = (text: string) =>
    text.replace(/\[mention:([^\]\s]+)\]/g, (raw, id: string) =>
      people[id] ? `[@${people[id].label}](${people[id].handle})` : raw,
    );

  it('serve exactly what scanning the hydrated body serves, without scanning it', () => {
    const bodies = [
      "[mention:u1] It's not smothered, see mention.org. #hash $FAIR @bob@x.social",
      'hi [mention:u2][mention:u1] and [mention:gone] www.example.com/a?b=1',
      '[@@alice@example.social](https://example.social/@alice) https://www.example.com/a/very/long/path/to/a/page',
      '[docs](not a link) [@](x) [@open( #ok someone@mention.org Node.js',
      '',
    ];
    for (const body of bodies) {
      const served = postTextFromStored(body, toStoredFacets(body), (id) => people[id]);
      expect({ body, served }).toEqual({ body, served: toPostText(hydrate(body)) });
    }
  });

  it('keep an unresolved placeholder as written and drop a facet past the body', () => {
    const body = 'to [mention:gone] mention.org';
    expect(postTextFromStored(body, toStoredFacets(body), () => undefined).text).toBe(body);
    expect(
      postTextFromStored(
        'short',
        [{ type: 'hashtag', start: 2, end: 99, tag: 'x' }],
        () => undefined,
      ),
    ).toEqual({
      text: 'short',
      facets: [],
    });
  });

  it('say whether a body carries a link, a bare domain included', () => {
    expect(storedFacetsHaveLink(toStoredFacets('see mention.org'))).toBe(true);
    expect(storedFacetsHaveLink(toStoredFacets('#tag @a@b.social someone@mention.org'))).toBe(
      false,
    );
  });
});
