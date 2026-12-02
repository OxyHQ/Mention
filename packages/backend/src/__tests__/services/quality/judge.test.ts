/**
 * The quality judge: what it calls junk, what it never may, and what it reads.
 * Every body here is synthetic.
 */

import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import type { AuthorImageHistory } from '../../../services/quality/imageHistory';
import { judgePost, type QualityAccount, type QualityPost } from '../../../services/quality/judge';

const { imageFarm } = MtnConfig.feed.recommendationQuality;
const SPAM = MtnConfig.feed.discoveryGate.spamRejectThreshold;

/** A text post with everything the judge can be told, and nothing wrong with it. */
const post = (overrides: Partial<QualityPost> = {}): QualityPost => ({
  body: 'The tide came in while we were still drawing on the sand.',
  structured: false,
  hasImage: false,
  hasVideo: false,
  hasOtherContent: false,
  spamScore: 0,
  ...overrides,
});
const picture = (overrides: Partial<QualityPost> = {}): QualityPost =>
  post({ body: '', hasImage: true, ...overrides });

const history = (sample: number, shortCaptionImages: number): AuthorImageHistory => ({
  sample,
  shortCaptionImages,
});
const FARM = history(imageFarm.minSample, imageFarm.minSample);
const ARTIST = history(10, 2);

const reasons = (candidate: QualityPost, account?: QualityAccount) =>
  judgePost(candidate, account).reasons;
const kept = (candidate: QualityPost, account?: QualityAccount) =>
  expect(judgePost(candidate, account)).toEqual({ verdict: 'keep', reasons: [] });

describe('a creator’s picture without words', () => {
  it.each([
    ['of an account nothing is known about', undefined],
    ['of an account that also writes', ARTIST],
    [
      'of an account with too few posts to say',
      history(imageFarm.minSample - 1, imageFarm.minSample - 1),
    ],
  ])('is kept: %s', (_name, imageHistory) => {
    kept(picture(), { imageHistory });
    kept(picture({ body: '#drawing 🎨' }), { imageHistory });
  });

  it('is kept when only its silence scored as spam', () => {
    kept(picture({ spamScore: 1 }), { imageHistory: ARTIST });
    kept(picture({ body: '🎨 :sparkles:', spamScore: 1 }));
    kept(post({ body: '', hasVideo: true, spamScore: 1 }));
    kept(post({ body: '', structured: true, spamScore: 1 }));
  });

  it('is junk from an account that posts little else', () => {
    expect(judgePost(picture(), { imageHistory: FARM })).toEqual({
      verdict: 'junk',
      reasons: ['image_farm'],
    });
    kept(post({ body: '', hasVideo: true }), { imageHistory: FARM });
    kept(picture({ structured: true }), { imageHistory: FARM });
    kept(picture({ body: 'a'.repeat(imageFarm.maxOwnLetters + 1) }), { imageHistory: FARM });
  });
});

describe('length alone', () => {
  it.each(['Yes', 'k', 'ok!', '42', 'Buenos días ☀️', 'おはよう', '好', 'مرحبا', '1/2'])(
    'never rejects a short post: %s',
    (body) => {
      kept(post({ body }), { imageHistory: FARM });
    },
  );
});

describe('a post with nothing in it', () => {
  it.each([
    '',
    '   ',
    '🫂🔥',
    '…',
    '#caturday',
    'https://example.com/a',
    '@someone@example.social',
  ])('is junk: %j', (body) => {
    expect(reasons(post({ body }))).toEqual(['no_content']);
  });

  it('is kept when it shows or carries something', () => {
    kept(post({ body: '', hasImage: true }));
    kept(post({ body: '', hasVideo: true }));
    kept(post({ body: '', structured: true }));
    kept(post({ body: '', hasOtherContent: true }));
    kept(post({ body: '', title: 'A headline' }));
  });

  it('is not judged when the caller cannot say what else it carries', () => {
    kept(post({ body: '', hasOtherContent: undefined }));
  });
});

describe('the other rules', () => {
  it('rejects a failed scrape and a wall of tags, picture or not', () => {
    expect(reasons(post({ body: 'Read more javascript:void(0)' }))).toEqual(['broken_body']);
    expect(reasons(picture({ body: 'look #one #two #three' }))).toEqual(['hashtag_stuffing']);
  });

  it('rejects confident spam and nothing short of it', () => {
    expect(reasons(post({ spamScore: SPAM }))).toEqual(['confident_spam']);
    kept(post({ spamScore: SPAM - 0.01 }));
    kept(post({ spamScore: undefined }));
    expect(reasons(picture({ body: 'Offer ends today', spamScore: SPAM }))).toEqual([
      'confident_spam',
    ]);
    expect(reasons(picture({ body: 'https://example.com/offer', spamScore: SPAM }))).toEqual([
      'confident_spam',
    ]);
  });

  it('gives every reason, in a fixed order', () => {
    const body = 'javascript:void(0) #a1 #b2 #c3';
    expect(reasons(picture({ body, spamScore: 1 }), { imageHistory: FARM })).toEqual([
      'broken_body',
      'hashtag_stuffing',
      'image_farm',
      'confident_spam',
    ]);
  });

  it('keeps everything it is told nothing damning about', () => {
    const unknown: QualityPost = {
      body: '',
      structured: false,
      hasImage: false,
      hasVideo: false,
    };
    kept(unknown);
    kept({ ...unknown, hasImage: true });
  });
});

describe('subject and viewpoint', () => {
  /** Records every property the judge reads off an input. */
  function spy<T extends object>(target: T, read: Set<string>): T {
    return new Proxy(target, {
      get(object, key) {
        if (typeof key === 'string') read.add(key);
        return Reflect.get(object, key);
      },
    });
  }

  it('are not inputs: the judge reads form and evidence, nothing else', () => {
    const postReads = new Set<string>();
    const accountReads = new Set<string>();
    const topical = {
      topics: ['politics'],
      hashtags: ['election'],
      language: 'en',
      engagement: { likes: 0 },
      followers: 0,
    };
    for (const candidate of [
      post(),
      picture(),
      post({ body: '' }),
      post({ spamScore: 1 }),
      picture({ spamScore: 1, title: 'x' }),
    ]) {
      judgePost(
        spy({ ...candidate, ...topical }, postReads),
        spy({ imageHistory: FARM, ...topical }, accountReads),
      );
    }
    expect([...postReads].sort()).toEqual([
      'body',
      'hasImage',
      'hasOtherContent',
      'hasVideo',
      'spamScore',
      'structured',
      'title',
    ]);
    expect([...accountReads]).toEqual(['imageHistory']);
  });

  it.each([
    ['We should raise the minimum wage.', 'We should abolish the minimum wage.'],
    ['Vote for the greens on Sunday!', 'Vote against the greens on Sunday!'],
    ['New episode about football #football', 'New episode about theology #theology'],
  ])('give opposite and unrelated texts of one shape one verdict', (first, second) => {
    for (const body of [first, second]) {
      kept(post({ body }));
      expect(reasons(picture({ body }), { imageHistory: FARM })).toEqual(['image_farm']);
    }
  });
});
