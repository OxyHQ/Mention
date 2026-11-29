/**
 * The shape rules a recommended post answers to, and the verdicts recommendation
 * gets from the quality judge on them. Every body here is synthetic.
 */

import { describe, expect, it } from 'vitest';
import { MtnConfig } from '@mention/shared-types';
import { isImageFarmHistory } from '../services/quality/imageHistory';
import { judgePost } from '../services/quality/judge';
import {
  countLetters,
  hasBrokenBody,
  isHashtagStuffed,
  isShortCaptionImage,
  ownText,
  SHAPE_BODY_LIMIT,
  type PostShape,
} from '../services/quality/postShape';

const config = MtnConfig.feed.recommendationQuality;

const image = (overrides: Partial<PostShape> = {}): PostShape => ({
  body: '',
  structured: false,
  hasImage: true,
  hasVideo: false,
  ...overrides,
});

describe('own letters', () => {
  it('drops links, hashtags, handles and mention placeholders', () => {
    const body =
      'Hola [mention:oxy-1] @someone @other@example.social #sunset https://example.com/a#b www.example.com mundo';
    expect(ownText(body).split(/\s+/)).toEqual(['Hola', 'mundo']);
    expect(countLetters(ownText(body))).toBe(9);
  });
});

describe('a short-captioned image', () => {
  const letters = (count: number) => 'a'.repeat(count);

  it('is judged on the letters the author wrote', () => {
    expect(isShortCaptionImage(image())).toBe(true);
    expect(isShortCaptionImage(image({ body: letters(config.imageFarm.maxOwnLetters) }))).toBe(
      true,
    );
    expect(isShortCaptionImage(image({ body: letters(config.imageFarm.maxOwnLetters + 1) }))).toBe(
      false,
    );
    expect(
      isShortCaptionImage(image({ body: `#${letters(80)} https://example.com/${letters(80)}` })),
    ).toBe(true);
  });

  it('counts a link post headline as the author’s text', () => {
    expect(
      isShortCaptionImage(
        image({ title: 'A headline that runs well past the forty letter mark of the rule' }),
      ),
    ).toBe(false);
  });

  it('never includes video, GIF, structured or text-only posts', () => {
    expect(isShortCaptionImage(image({ hasVideo: true }))).toBe(false);
    expect(isShortCaptionImage(image({ structured: true }))).toBe(false);
    expect(isShortCaptionImage(image({ hasImage: false, body: 'ok' }))).toBe(false);
  });

  it('never judges a body longer than the history read keeps', () => {
    expect(
      isShortCaptionImage(image({ body: `https://e.com/${'x'.repeat(SHAPE_BODY_LIMIT)}` })),
    ).toBe(false);
  });
});

describe('an account’s image history', () => {
  const { minSample, minShare } = config.imageFarm;

  it('needs a minimum sample and a majority share', () => {
    expect(isImageFarmHistory(undefined)).toBe(false);
    expect(isImageFarmHistory({ sample: minSample - 1, shortCaptionImages: minSample - 1 })).toBe(
      false,
    );
    expect(isImageFarmHistory({ sample: 10, shortCaptionImages: Math.ceil(10 * minShare) })).toBe(
      true,
    );
    expect(
      isImageFarmHistory({ sample: 10, shortCaptionImages: Math.ceil(10 * minShare) - 1 }),
    ).toBe(false);
  });
});

describe('hashtag stuffing', () => {
  it('needs both several tags and little prose around them', () => {
    expect(isHashtagStuffed('look #one #two #three')).toBe(true);
    expect(isHashtagStuffed('one two three four five six seven eight nine #a1 #b2 #c3')).toBe(true);
    expect(isHashtagStuffed('one two three four five six seven eight nine words #a1 #b2 #c3')).toBe(
      false,
    );
    expect(isHashtagStuffed('#one #two')).toBe(false);
  });

  it('does not read a link anchor as a hashtag', () => {
    expect(isHashtagStuffed('read #one #two https://example.com/page#section-3')).toBe(false);
  });
});

describe('a broken scraped body', () => {
  it('is recognised wherever the marker sits', () => {
    expect(hasBrokenBody('Read more javascript:void(0) Share')).toBe(true);
    expect(hasBrokenBody('JavaScript:void(0)')).toBe(true);
    expect(hasBrokenBody('I like writing JavaScript')).toBe(false);
  });
});

describe('scripts the length thresholds were never measured on', () => {
  const sentences = [
    '今日は朝から近所の公園まで散歩をしました',
    '今天早上我们去附近的公园散步了很久',
    '오늘 아침 근처 공원 산책 다녀 왔어요',
    'เช้านี้เราไปเดินเล่นที่สวน',
  ];

  it.each(sentences)('are never judged short or stuffed: %s', (sentence) => {
    expect(isShortCaptionImage(image({ body: sentence }))).toBe(false);
    expect(isShortCaptionImage(image({ title: sentence }))).toBe(false);
    expect(isHashtagStuffed(`${sentence} #one #two #three`)).toBe(false);
  });

  it('still judges what carries no such prose: a bare picture, or a wall of tags', () => {
    expect(isShortCaptionImage(image())).toBe(true);
    expect(isShortCaptionImage(image({ body: '#散歩 #公園' }))).toBe(true);
    expect(isHashtagStuffed('#散歩 #公園 #아침')).toBe(true);
    expect(isHashtagStuffed('look #散歩 #公園 #아침')).toBe(true);
  });
});

describe('what the rules leave alone', () => {
  it('keeps short text posts and short-captioned videos', () => {
    for (const body of ['Good morning', 'Yes', '']) {
      expect(hasBrokenBody(body)).toBe(false);
      expect(isHashtagStuffed(body)).toBe(false);
    }
    expect(isShortCaptionImage(image({ hasImage: false, hasVideo: true }))).toBe(false);
  });
});

describe('what recommendation gets from the judge', () => {
  it('is measured with these thresholds', () => {
    expect(config.brokenBodyMarkers).toEqual(['javascript:void(0)']);
    expect(config.hashtagStuffing).toEqual({ minHashtags: 3, hashtagWeight: 3 });
    expect(config.imageFarm).toMatchObject({
      maxOwnLetters: 40,
      minShare: 0.6,
      minSample: 6,
      sampleSize: 30,
    });
    expect(SHAPE_BODY_LIMIT).toBe(1000);
  });

  const bodies = [
    '',
    'ok',
    '🔥🔥',
    '#one',
    '#one #two #three',
    'https://example.com/a',
    'BUY NOW!!!!!!!!!! https://example.com/a https://example.com/b',
    'javascript:void(0)',
    'javascript:void(0) #one #two #three',
    'a'.repeat(config.imageFarm.maxOwnLetters),
    'a'.repeat(config.imageFarm.maxOwnLetters + 1),
    'a'.repeat(SHAPE_BODY_LIMIT + 1),
    '今天早上我们去附近的公园散步了很久',
  ];
  const flags = [false, true];
  const shapes: PostShape[] = bodies.flatMap((body) =>
    flags.flatMap((hasImage) =>
      flags.flatMap((hasVideo) =>
        flags.flatMap((structured) =>
          [undefined, 'A headline well past the forty letters the image rule allows'].map(
            (title) => ({ body, title, structured, hasImage, hasVideo }),
          ),
        ),
      ),
    ),
  );
  const histories = [
    undefined,
    { sample: 0, shortCaptionImages: 0 },
    { sample: 5, shortCaptionImages: 5 },
    { sample: 10, shortCaptionImages: 5 },
    { sample: 10, shortCaptionImages: 6 },
  ];

  it('is the three shape rules and nothing else, the first one that applies', () => {
    for (const shape of shapes) {
      for (const imageHistory of histories) {
        // The screen's precedence, written out.
        let expected: string | undefined;
        if (hasBrokenBody(shape.body)) expected = 'broken_body';
        else if (isHashtagStuffed(shape.body)) expected = 'hashtag_stuffing';
        else if (isShortCaptionImage(shape) && isImageFarmHistory(imageHistory)) {
          expected = 'image_farm';
        }
        const { reasons } = judgePost(shape, { imageHistory });
        expect(reasons[0]).toBe(expected);
        expect(reasons).not.toContain('confident_spam');
        expect(reasons).not.toContain('no_content');
      }
    }
  });
});
