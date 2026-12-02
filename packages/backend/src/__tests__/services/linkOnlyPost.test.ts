import { describe, it, expect } from 'bun:test';
import { MtnConfig } from '@mention/shared-types';
import { baselineContentClassifier } from '../../services/moderation/BaselineContentClassifier';
import {
  carriesOnlyText,
  readLinkOnlyBody,
} from '../../services/moderation/contentClassification/linkOnly';
import { computeDeterministicScores } from '../../services/moderation/contentClassification/spamQuality';
import {
  classifyPostBaseline,
  type CreatePostParams,
} from '../../services/posts/PostCreationService';

/**
 * A link-only post is links and mentions on a post that carries nothing else. It
 * scores the same however its mentions are written; every other post is scored
 * as written.
 */

const HANDLES = ['robin', 'sasha', 'noor', 'kim', 'ariel'];

type Form = (index: number) => string;

const typed: Form = (i) => `@${HANDLES[i]}`;
const OTHER_FORMS: ReadonlyArray<readonly [string, Form]> = [
  ['a typed federated handle', (i) => `@${HANDLES[i]}@social.example`],
  ['a placeholder', (i) => `[mention:65f0a1b2c3d4e5f60123456${i}]`],
  ['a placeholder with a UUID', (i) => `[mention:0192f0a1-b2c3-7d4e-8f60-12345678900${i}]`],
  [
    'a source link',
    (i) => `[@@${HANDLES[i]}@social.example](https://social.example/@${HANDLES[i]})`,
  ],
  ['a local link', (i) => `[@${HANDLES[i]}](${HANDLES[i]})`],
  ['a link with a loud label', (i) => `[@@BUYNOWWWWWWWWWW](https://social.example/buy-now-${i})`],
];

/** Bracketed text that is not read as a mention. */
const NOT_MENTIONS: ReadonlyArray<readonly [string, Form]> = [
  ['a placeholder holding a domain', (i) => `[mention:other${i}.example]`],
  ['a placeholder holding a URL', (i) => `[mention:https://other.example/${i}]`],
  ['a link labelled with several words', (i) => `[@several words of prose ${i}](x)`],
  ['a link whose target is prose', (i) => `[@${HANDLES[i]}](several words ${i})`],
];

const LINKS = [
  'https://news.example/story',
  'https://news.example/a https://news.example/b',
  'https://news.example/A-LOUD-PATH-AAAAAAAAAA',
];

/** Anything beside links and mentions. Short and non-Latin bodies are posts. */
const MORE = [
  'Agreed.',
  'k',
  '7',
  'ありがとう',
  '好的，明天见',
  'شكرا جزيلا',
  'धन्यवाद',
  '👍',
  ':wave:',
  '.',
  '#news',
  'www.news.example',
  'https://news.example/story 👍',
  'これ https://news.example/story',
  'Worth a read https://news.example/story',
];

const bodiesOf = (form: Form, count: number, tail: string): string[] => {
  const mentions = Array.from({ length: count }, (_, i) => form(i));
  return [
    [...mentions, tail].join(' '),
    [tail, ...mentions].join(' '),
    [...mentions, tail].join('\n'),
  ];
};

const bodyOnly = { bodyOnly: true } as const;
const score = (body: string) => computeDeterministicScores(body, 0, bodyOnly);

describe.each(OTHER_FORMS)('a link-only post that mentions with %s', (_name, form) => {
  it.each([1, 2, 5])('scores as with typed handles (%i mentioned)', (count) => {
    for (const link of LINKS) {
      const expected = bodiesOf(typed, count, link).map(score);
      expect(bodiesOf(form, count, link).map(score)).toEqual(expected);
    }
  });

  it('reaches the discovery gate’s quality floor', () => {
    expect(score(`${form(0)} ${LINKS[0]}`).quality).toBeLessThanOrEqual(
      MtnConfig.feed.discoveryGate.qualityRejectThreshold,
    );
  });
});

describe('the corpus beside the text-only scores', () => {
  const forms = [['a typed handle', typed] as const, ...OTHER_FORMS, ...NOT_MENTIONS];
  const corpus = forms.flatMap(([name, form]) =>
    [0, 1, 2, 5].flatMap((count) =>
      [...LINKS, '', ...MORE].flatMap((tail) =>
        bodiesOf(form, count, tail).flatMap((body) =>
          [0, 4].map((tags) => ({ name, count, tail, tags, body })),
        ),
      ),
    ),
  );

  it('changes link-only bodies and no other', () => {
    const changed = corpus.filter(({ body, tags }) => {
      const written = computeDeterministicScores(body, tags);
      const read = computeDeterministicScores(body, tags, bodyOnly);
      return JSON.stringify(read) !== JSON.stringify(written);
    });
    const linkOnly = corpus.filter(
      ({ name, count, tail, tags }) =>
        tags === 0 && count > 0 && LINKS.includes(tail) && OTHER_FORMS.some(([n]) => n === name),
    );

    expect(changed.map((entry) => entry.body)).toEqual(linkOnly.map((entry) => entry.body));
    expect(linkOnly.length).toBeGreaterThan(0);
  });

  it('changes nothing for a post that may carry more than its body', () => {
    for (const { body, tags } of corpus) {
      expect(computeDeterministicScores(body, tags, { bodyOnly: false })).toEqual(
        computeDeterministicScores(body, tags),
      );
    }
  });
});

describe('readLinkOnlyBody', () => {
  it('writes each mention as a typed handle and keeps the links', () => {
    expect(
      readLinkOnlyBody('[mention:65f0a1b2c3d4e5f601234567][@robin](robin) https://a.example/x'),
    ).toBe('@m @m https://a.example/x');
  });

  it('returns a body without a link as written', () => {
    const body = '[mention:65f0a1b2c3d4e5f601234567]';
    expect(readLinkOnlyBody(body)).toBe(body);
  });
});

describe('carriesOnlyText', () => {
  it('accepts a body, in one language or several', () => {
    expect(carriesOnlyText({ text: 'a', media: [], attachments: [] })).toBe(true);
    expect(carriesOnlyText({ variants: [{ source: 'author', text: 'a' }] })).toBe(true);
  });

  it.each([
    ['media', { media: [{ id: 'm', type: 'image' as const }] }],
    ['a poll', { pollId: 'poll' }],
    ['a headline', { title: 'A headline' }],
    ['a subject link', { linkUrl: 'https://news.example/story' }],
    [
      'media on a rendition',
      {
        variants: [
          { source: 'author' as const, text: 'a', media: [{ id: 'm', type: 'image' as const }] },
        ],
      },
    ],
  ])('refuses a post with %s', (_name, content) => {
    expect(carriesOnlyText(content)).toBe(false);
  });
});

describe('the write-time classification', () => {
  const placeholder = '[mention:65f0a1b2c3d4e5f601234567]';
  const body = `${placeholder} https://news.example/story`;

  it('reads a link-only post as one', async () => {
    const classify = (text: string) =>
      baselineContentClassifier.classify({ text, isFederated: true, bodyOnly: true });

    expect((await classify(body)).scores).toEqual(
      (await classify('@robin https://news.example/story')).scores,
    );
  });

  const params = (extra: Partial<CreatePostParams> = {}): CreatePostParams => ({
    oxyUserId: 'author',
    content: { text: body },
    ...extra,
  });
  const spamOf = async (extra?: Partial<CreatePostParams>) => {
    const input = params(extra);
    const result = await classifyPostBaseline(input, input.content.text ?? '');
    return result.postClassification?.scores?.spam;
  };

  it('knows a post that is only its body', async () => {
    expect(await spamOf()).toBe(computeDeterministicScores(body, 0, bodyOnly).spam);
  });

  it.each<[string, Partial<CreatePostParams>]>([
    ['media', { content: { text: body, media: [{ id: 'm', type: 'image' }] } }],
    ['a poll', { content: { text: body, pollId: 'poll' } }],
    ['a quote', { quoteOf: 'quoted' }],
    ['something its source showed', { carriesMoreThanBody: true }],
    ['an unresolved quote', { status: 'incomplete' }],
  ])('scores a post with %s as written', async (_name, extra) => {
    expect(await spamOf(extra)).toBe(computeDeterministicScores(body, 0).spam);
  });
});
