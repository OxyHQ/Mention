import type { ClarityDocument } from '@mention/shared-types/post';
import { itemLinkPlans, itemURLs } from '@/Sources/MentionPost/PostLinks.bloom';
import { extractUrls } from '../extractUrls';
import { postLinkCards } from '../postLinkCards';

// PostItem's link cards are read in Bloom (MentionPost/PostLinks.bloom); it must read every post as
// `postLinkCards` does: the same cards, in the same order, each with the same address, the same
// document and the same body addresses it shows.

function doc(canonicalUrl: string, requestedUrl?: string, title?: string): ClarityDocument {
  return {
    id: `doc-${canonicalUrl}-${requestedUrl ?? ''}`,
    canonicalUrl,
    ...(requestedUrl === undefined ? {} : { requestedUrl }),
    ...(title === undefined ? {} : { title }),
    description: `about ${canonicalUrl}`,
    imageUrl: `https://cloud.example/${encodeURIComponent(canonicalUrl)}.webp`,
    type: 'article',
    status: 'indexed',
    authors: [],
    evidence: {},
  } as unknown as ClarityDocument;
}

interface Card {
  url: string;
  sources: string[];
  /** The card's document, as its index in the post's documents. */
  document: number | null;
}

function fromTs(text: string, documents: ClarityDocument[], quoted: string[]): Card[] {
  return postLinkCards(text, documents, quoted).map((card) => ({
    url: card.url,
    sources: card.sourceUrls,
    document: card.document ? documents.indexOf(card.document) : null,
  }));
}

function fromBloom(text: string, documents: ClarityDocument[], quoted: string[]): Card[] {
  // The address scan is `itemURLs` (checked against `extractUrls` below); the cards read the TS
  // scan's addresses, so each half is compared on its own.
  const addresses = documents.map((d) => ({
    canonical: d.canonicalUrl ?? '',
    requested: d.requestedUrl ?? '',
  }));
  return itemLinkPlans(extractUrls(text), addresses, quoted).map(
    (card: { url: string; sources: readonly string[]; document?: number | null }) => ({
      url: card.url,
      sources: [...card.sources],
      document: card.document ?? null,
    }),
  );
}

const VIBBR = 'https://vibbr.co/e/evt_0123456789abcdef01234567';

const CASES: Array<[string, string, ClarityDocument[], string[]]> = [
  ['no link', 'hello world', [], []],
  ['one link, no document', 'read https://example.com/a', [], []],
  [
    'one link with its document',
    'read https://example.com/a',
    [doc('https://example.com/a', undefined, 'A')],
    [],
  ],
  [
    'requested address resolves to the canonical one',
    'read https://ex.com/a?utm=1',
    [doc('https://example.com/a', 'https://ex.com/a?utm=1', 'A')],
    [],
  ],
  [
    'three links',
    'https://a.com/1 and https://b.com/2 then https://c.com/3',
    [doc('https://b.com/2', undefined, 'B')],
    [],
  ],
  [
    'five links, capped at four',
    'https://a.com https://b.com https://c.com https://d.com https://e.com',
    [],
    [],
  ],
  [
    'two anchors of one page are one card',
    'https://example.com/p#one and https://example.com/p#two',
    [],
    [],
  ],
  ['a document outside the text', 'no links here', [doc('https://x.com/doc', undefined, 'X')], []],
  [
    'quoted post link takes no slot',
    'https://mention.org/@a/posts/1 https://a.com https://b.com https://c.com https://d.com',
    [],
    ['https://mention.org/@a/posts/1'],
  ],
  [
    'quoted post by an alias of its document',
    'https://x.com/a/status/1?s=20 and https://news.com/z',
    [doc('https://x.com/a/status/1', 'https://x.com/a/status/1?s=20', 'tweet')],
    ['https://x.com/a/status/1/'],
  ],
  ['own profile is a mention', 'hi https://mention.org/@alice and https://a.com', [], []],
  ['own profile on an alias host', 'hi https://www.mention.earth/@bob/ yo', [], []],
  ['own actor uri', 'https://mention.org/ap/users/carol', [], []],
  ['another instance profile keeps its card', 'https://mastodon.social/@dan', [], []],
  ['homiio case', 'https://homiio.com/evictions/case-1 https://a.com', [], []],
  ['vibbr event', `${VIBBR} https://a.com`, [doc(VIBBR, undefined, 'Party')], []],
  ['vibbr look-alike keeps its card', 'https://vibbr.co/e/evt_XYZ', [], []],
  [
    'profile filter runs after the cap',
    'https://mention.org/@a https://mention.org/@b https://a.com https://b.com https://c.com',
    [],
    [],
  ],
  [
    'two documents for one address: the later wins',
    'https://a.com/x',
    [doc('https://a.com/x', undefined, 'first'), doc('https://a.com/x', undefined, 'second')],
    [],
  ],
];

describe('itemLinkCards (Bloom) reads a post as postLinkCards', () => {
  it.each(CASES)('%s', (_name, text, documents, quoted) => {
    expect(fromBloom(text, documents, quoted)).toEqual(fromTs(text, documents, quoted));
  });

  it('agrees on random posts', () => {
    // A small deterministic generator, so a failure reproduces.
    let seed = 0x2412;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pool = [
      'https://a.com',
      'https://a.com/',
      'https://a.com/x',
      'https://a.com/x#frag',
      'https://a.com/x?q=1',
      'https://A.com/x',
      'https://b.org/path/deep/',
      'http://c.net/p',
      'https://mention.org/@alice',
      'https://mention.earth/@bob',
      'https://www.mention.org/ap/users/carol/',
      'https://mention.org/@a/posts/9',
      'https://homiio.com/evictions/c1',
      'https://homiio.com/evictions/c1/x',
      VIBBR,
      'https://x.com/u/status/7',
      'https://x.com/u/status/7?s=20',
    ];
    const words = ['hi', 'and', '(see', 'look:', 'yes.', '\n', '\n\n'];
    for (let round = 0; round < 3000; round++) {
      const parts: string[] = [];
      const count = next(8);
      for (let i = 0; i < count; i++) {
        parts.push(next(2) === 0 ? pool[next(pool.length)] : words[next(words.length)]);
      }
      const text = parts.join(' ');
      const documents: ClarityDocument[] = [];
      for (let i = next(4); i > 0; i--) {
        const canonical = pool[next(pool.length)];
        const requested = next(3) === 0 ? pool[next(pool.length)] : undefined;
        documents.push(doc(canonical, requested, next(2) === 0 ? `T${i}` : undefined));
      }
      const quoted = next(3) === 0 ? [pool[next(pool.length)]] : [];
      expect({ text, documents, quoted, cards: fromBloom(text, documents, quoted) }).toEqual({
        text,
        documents,
        quoted,
        cards: fromTs(text, documents, quoted),
      });
    }
  });
});

describe('itemURLs (Bloom) finds the addresses extractUrls finds', () => {
  const TEXTS = [
    'plain text',
    'one https://a.com/x',
    'two https://a.com/x and http://b.org/y.',
    'twice https://a.com/x https://a.com/x',
    'in brackets (https://a.com/x) here',
    'end of line https://a.com/x\nnext line https://b.com/',
    'query https://a.com/x?y=1&z=2, then more',
    'https://a.com/x!',
    'bare www.a.com/x here',
    'a sentence ending www.a.com.',
    '(see www.a.com)',
    'mid-word xhttps://a.com and awww.b.org',
    'wiki https://en.wikipedia.org/wiki/Foo_(bar) and [https://a.com/x]',
    'not an address: WWW.A.COM or www. alone',
    'curly quotes “https://a.com/x” and www.b.org»',
  ];
  it.each(TEXTS)('%s', (text) => {
    expect([...itemURLs(text)]).toEqual(extractUrls(text));
  });
});
