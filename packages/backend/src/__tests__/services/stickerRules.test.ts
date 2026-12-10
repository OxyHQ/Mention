/**
 * Story stickers' rules that need no database: what each sticker kind must carry and how it is
 * stored, the one-of-each limit, the canvas story and its gradient, a song's snippet, and what a
 * reader may know of an interactive sticker's responses.
 */

import { describe, expect, it } from 'bun:test';
import type { CreateStoryLayer } from '@mention/shared-types';
import type { StickerAggregates } from '../../db/stories/stickerRepository';
import {
  assertStickerLimits,
  musicPreviewUrl,
  parseStickerContent,
  stickerStateFor,
} from '../../services/stories/stickerRules';
import { parseCreateStory, parseOverlay } from '../../services/stories/storyService';

const NOW = new Date('2026-12-09T12:00:00.000Z');

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'accepted';
}

const at = { x: 0.5, y: 0.5 };
const layer = (input: Partial<CreateStoryLayer> & Pick<CreateStoryLayer, 'kind'>) =>
  parseOverlay({ ...at, ...input } as CreateStoryLayer, 0, NOW);

describe('sticker kinds', () => {
  it('stores a catalogue sticker with its still and, when it has one, its animation', () => {
    expect(
      layer({
        kind: 'sticker',
        image: 'https://cloud.oxy.so/s.webp',
        url: 'https://cloud.oxy.so/s.json',
      }),
    ).toMatchObject({
      kind: 'sticker',
      image: 'https://cloud.oxy.so/s.webp',
      url: 'https://cloud.oxy.so/s.json',
    });
    expect(layer({ kind: 'sticker', image: 'https://cloud.oxy.so/s.webp' })).toMatchObject({
      url: null,
    });
    expect(
      refusal(() =>
        layer({ kind: 'sticker', image: 'https://cloud.oxy.so/s.webp', url: 'http://x/s.json' }),
      ),
    ).not.toBe('accepted');
  });

  it('stores a styled text layer with its size', () => {
    expect(
      layer({
        kind: 'text',
        text: 'Hi',
        scale: 1.5,
        style: {
          font: 'neon',
          color: '#FFAA00',
          background: 'translucent',
          align: 'start',
          size: 40,
        },
      }),
    ).toMatchObject({
      kind: 'text',
      text: 'Hi',
      scale: 1.5,
      data: {
        style: {
          font: 'neon',
          color: '#ffaa00',
          background: 'translucent',
          align: 'start',
          size: 40,
        },
      },
    });
    expect(refusal(() => layer({ kind: 'text', text: 'x', scale: 9 }))).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        layer({
          kind: 'text',
          text: 'x',
          style: { font: 'comic' as never, color: '#ffffff', background: 'none', align: 'center' },
        }),
      ),
    ).toBe('INVALID_STORY');
  });

  it('keeps a hashtag without its #, and refuses one with spaces', () => {
    expect(layer({ kind: 'hashtag', text: '#Mention_2026' })).toMatchObject({
      text: 'Mention_2026',
    });
    expect(refusal(() => layer({ kind: 'hashtag', text: 'two words' }))).toBe('INVALID_STORY');
  });

  it('stores a place, a song and a photo', () => {
    expect(
      layer({
        kind: 'location',
        location: { name: 'Barcelona', placeId: 'osm:1', lat: 41.4, lon: 2.2 },
      }),
    ).toMatchObject({
      text: 'Barcelona',
      data: { location: { name: 'Barcelona', lat: 41.4, lon: 2.2 } },
    });
    expect(refusal(() => layer({ kind: 'location', location: { name: 'X', lat: 120 } }))).toBe(
      'INVALID_STORY',
    );
    expect(
      layer({
        kind: 'music',
        music: { trackId: 't1', title: 'Song', artist: 'Band', startSec: 30 },
      }),
    ).toMatchObject({
      text: 'Song',
      data: { subtitle: 'Band', music: { trackId: 't1', startSec: 30 } },
    });
    expect(
      layer({
        kind: 'photo',
        mediaId: 'file-1',
        photo: { frame: 'polaroid', caption: 'Summer', takenAt: '2026-08-01T10:00:00Z' },
      }),
    ).toMatchObject({
      mediaId: 'file-1',
      data: {
        photo: { frame: 'polaroid', caption: 'Summer', takenAt: '2026-08-01T10:00:00.000Z' },
      },
    });
    expect(refusal(() => layer({ kind: 'photo', photo: { frame: 'none' } }))).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        layer({
          kind: 'photo',
          mediaId: 'f',
          photo: { frame: 'none', takenAt: '2027-12-09T00:00:00Z' },
        }),
      ),
    ).toBe('INVALID_STORY');
    expect(refusal(() => layer({ kind: 'gif' }))).toBe('INVALID_STORY');
    expect(layer({ kind: 'gif', mediaId: 'gif-file' })).toMatchObject({ mediaId: 'gif-file' });
  });

  it('takes one emoji, never words, for an emoji layer and a slider', () => {
    expect(layer({ kind: 'emoji', text: '😍' })).toMatchObject({ text: '😍' });
    expect(refusal(() => layer({ kind: 'emoji', text: 'love' }))).toBe('INVALID_STORY');
    expect(layer({ kind: 'slider', text: 'How hot?', slider: { emoji: '🔥' } })).toMatchObject({
      data: { slider: { emoji: '🔥' } },
    });
    expect(refusal(() => layer({ kind: 'slider', slider: { emoji: 'a' } }))).toBe('INVALID_STORY');
  });

  it('asks a poll for 2 to 4 short options', () => {
    expect(
      layer({ kind: 'poll', text: 'Which?', poll: { options: [' Yes ', 'No'] } }),
    ).toMatchObject({
      text: 'Which?',
      data: { poll: { options: ['Yes', 'No'] } },
    });
    expect(refusal(() => layer({ kind: 'poll', poll: { options: ['Only'] } }))).toBe(
      'INVALID_STORY',
    );
    expect(
      refusal(() => layer({ kind: 'poll', poll: { options: ['a', 'b', 'c', 'd', 'e'] } })),
    ).toBe('INVALID_STORY');
    expect(refusal(() => layer({ kind: 'poll', poll: { options: ['a', ''] } }))).toBe(
      'INVALID_STORY',
    );
  });

  it('asks a question for its words, and keeps a shared answer', () => {
    expect(refusal(() => layer({ kind: 'question' }))).toBe('INVALID_STORY');
    expect(
      layer({ kind: 'question', text: 'Ask me', question: { answer: 'Pizza' } }),
    ).toMatchObject({ data: { question: { answer: 'Pizza' } } });
  });

  it('ends a countdown in the future, within a year', () => {
    expect(
      layer({ kind: 'countdown', text: 'Launch', countdown: { endsAt: '2026-12-24T18:00:00Z' } }),
    ).toMatchObject({ data: { countdown: { endsAt: '2026-12-24T18:00:00.000Z' } } });
    expect(
      refusal(() =>
        layer({ kind: 'countdown', text: 'Past', countdown: { endsAt: '2026-12-01T00:00:00Z' } }),
      ),
    ).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        layer({ kind: 'countdown', text: 'Far', countdown: { endsAt: '2028-12-01T00:00:00Z' } }),
      ),
    ).toBe('INVALID_STORY');
    expect(
      refusal(() => layer({ kind: 'countdown', countdown: { endsAt: '2026-12-24T18:00:00Z' } })),
    ).toBe('INVALID_STORY');
  });

  it('stores an "Add yours" prompt, with a song for its music variant', () => {
    expect(layer({ kind: 'add_yours', text: 'Your pet' })).toMatchObject({
      data: { addYours: { variant: 'prompt' } },
    });
    expect(
      layer({
        kind: 'add_yours',
        text: 'Your song',
        addYours: { variant: 'music' },
        music: { trackId: 't', title: 'T', artist: 'A', startSec: 0 },
      }),
    ).toMatchObject({ data: { addYours: { variant: 'music' }, music: { trackId: 't' } } });
    expect(
      refusal(() => layer({ kind: 'add_yours', text: 'x', addYours: { variant: 'music' } })),
    ).toBe('INVALID_STORY');
  });

  it('caps a drawing and keeps its points on the frame', () => {
    const stroke = {
      tool: 'marker' as const,
      color: '#000000',
      width: 0.01,
      points: [0.1, 0.1, 0.2, 0.3],
    };
    expect(layer({ kind: 'drawing', drawing: { strokes: [stroke] } })).toMatchObject({
      text: null,
      data: { drawing: { strokes: [stroke] } },
    });
    expect(
      refusal(() =>
        layer({ kind: 'drawing', drawing: { strokes: [{ ...stroke, points: [0.1, 1.2] }] } }),
      ),
    ).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        layer({
          kind: 'drawing',
          drawing: { strokes: [{ ...stroke, points: new Array(8002).fill(0.5) }] },
        }),
      ),
    ).toBe('INVALID_STORY');
  });

  it("stores a reply's words, its author's name and picture", () => {
    expect(
      layer({
        kind: 'reply',
        text: ' Great clip! ',
        subtitle: 'Ana',
        image: 'https://cdn.test/ana.jpg',
      }),
    ).toMatchObject({
      kind: 'reply',
      text: 'Great clip!',
      image: 'https://cdn.test/ana.jpg',
      data: { subtitle: 'Ana' },
    });
    expect(layer({ kind: 'reply', text: 'Hi', subtitle: 'Ana' })).toMatchObject({ image: null });
    expect(refusal(() => layer({ kind: 'reply', subtitle: 'Ana' }))).toBe('INVALID_STORY');
    expect(refusal(() => layer({ kind: 'reply', text: 'Hi' }))).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        layer({ kind: 'reply', text: 'Hi', subtitle: 'Ana', image: 'http://cdn.test/a.jpg' }),
      ),
    ).toBe('INVALID_STORY');
    expect(refusal(() => layer({ kind: 'reply', text: 'x'.repeat(501), subtitle: 'Ana' }))).toBe(
      'INVALID_STORY',
    );
  });

  it('parses the content of a kind alone', () => {
    expect(parseStickerContent('reveal', { kind: 'reveal', x: 0, y: 0 }, 'o', NOW)).toEqual({
      text: null,
      image: null,
      url: null,
      mediaId: null,
      data: null,
    });
  });
});

describe('a story with stickers', () => {
  it('carries at most one of each interactive sticker', () => {
    expect(() => assertStickerLimits(['poll', 'question', 'slider', 'text', 'text'])).not.toThrow();
    expect(refusal(() => assertStickerLimits(['poll', 'poll']))).toBe('INVALID_STORY');
    expect(refusal(() => assertStickerLimits(['drawing', 'drawing']))).toBe('INVALID_STORY');
  });

  it('takes a canvas story of layers alone, with a gradient', () => {
    const { story } = parseCreateStory(
      'author',
      {
        kind: 'text',
        background: '#112233',
        backgroundEnd: '#445566',
        overlays: [{ kind: 'emoji', x: 0.5, y: 0.5, text: '🎉' }],
      },
      NOW,
    );
    expect(story).toMatchObject({ kind: 'text', text: null, backgroundEnd: '#445566' });
    expect(refusal(() => parseCreateStory('author', { kind: 'text' }, NOW))).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        parseCreateStory('author', { kind: 'text', text: 'x', backgroundEnd: '#000000' }, NOW),
      ),
    ).toBe('INVALID_STORY');
  });

  it('names the "Add yours" sticker it answers', () => {
    expect(
      parseCreateStory(
        'author',
        { kind: 'text', text: 'mine', respondsTo: { overlayId: 'ov-1' } },
        NOW,
      ).respondsToOverlayId,
    ).toBe('ov-1');
  });

  it("builds a song's snippet address", () => {
    expect(musicPreviewUrl('https://api.syra.fm/', 't 1', 12.6)).toBe(
      'https://api.syra.fm/api/preview/t%201.mp3?start=13',
    );
  });
});

function aggregates(over: Partial<StickerAggregates> = {}): StickerAggregates {
  return {
    pollCounts: new Map([['poll', [3, 1]]]),
    pollVoted: new Map(),
    slider: new Map([['slider', { average: 0.6, count: 5 }]]),
    sliderValue: new Map(),
    answerCounts: new Map([['question', 4]]),
    answered: new Set(),
    reminderCounts: new Map([['countdown', 2]]),
    reminded: new Set(),
    addYoursCounts: new Map([['add', 7]]),
    ...over,
  };
}

describe('what a reader may know of a sticker', () => {
  it("shows a poll's tallies to the author, and to a reader only once they voted", () => {
    const poll = { id: 'poll', kind: 'poll' as const };
    expect(stickerStateFor(poll, true, aggregates())).toEqual({ counts: [3, 1], responders: 4 });
    expect(stickerStateFor(poll, false, aggregates())).toEqual({});
    expect(stickerStateFor(poll, false, aggregates({ pollVoted: new Map([['poll', 0]]) }))).toEqual(
      { counts: [3, 1], voted: 0 },
    );
  });

  it("shows a slider's average after the reader slid, its count to the author alone", () => {
    const slider = { id: 'slider', kind: 'slider' as const };
    expect(stickerStateFor(slider, true, aggregates())).toEqual({ responders: 5, average: 0.6 });
    expect(stickerStateFor(slider, false, aggregates())).toEqual({});
    expect(
      stickerStateFor(slider, false, aggregates({ sliderValue: new Map([['slider', 0.9]]) })),
    ).toEqual({ value: 0.9, average: 0.6 });
  });

  it('keeps question and countdown counts to the author, an "Add yours" count for everyone', () => {
    expect(stickerStateFor({ id: 'question', kind: 'question' }, false, aggregates())).toEqual({});
    expect(stickerStateFor({ id: 'question', kind: 'question' }, true, aggregates())).toEqual({
      responders: 4,
    });
    expect(stickerStateFor({ id: 'countdown', kind: 'countdown' }, false, aggregates())).toEqual({
      reminded: false,
    });
    expect(stickerStateFor({ id: 'add', kind: 'add_yours' }, false, aggregates())).toEqual({
      responders: 7,
    });
    expect(stickerStateFor({ id: 'x', kind: 'emoji' }, false, aggregates())).toBeUndefined();
  });
});
