/**
 * The rules of a highlight that need no database: what a create or an edit may carry, the archive's
 * cursor, and which cover a reader is shown.
 */

import { describe, expect, it } from 'bun:test';
import {
  decodeArchiveCursor,
  encodeArchiveCursor,
  parseCover,
  parseStoryIds,
  parseTitle,
  toHighlight,
} from '../../services/stories/highlightService';
import type { StoryHighlightRow } from '../../db/stories/highlightRepository';
import type { StoryRow } from '../../db/stories/storyRepository';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'accepted';
}

const AT = new Date('2026-12-09T12:00:00.000Z');

function story(id: string, overrides: Partial<StoryRow> = {}): StoryRow {
  return {
    id,
    oxyUserId: 'author',
    kind: 'image',
    mediaId: `file-${id}`,
    width: null,
    height: null,
    durationSec: null,
    alt: null,
    text: null,
    background: null,
    fit: 'cover',
    audience: 'everyone',
    createdAt: AT,
    expiresAt: AT,
    ...overrides,
  };
}

function highlight(overrides: Partial<StoryHighlightRow> = {}): StoryHighlightRow {
  return {
    id: 'h1',
    oxyUserId: 'author',
    title: 'Trips',
    coverStoryId: null,
    coverMediaId: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

const author = { viewerId: 'author', req: {} };
const reader = { viewerId: 'reader', req: {} };

describe('parseTitle', () => {
  it('trims, and refuses an empty, a non-string or an over-long title', () => {
    expect(parseTitle('  Summer  ')).toBe('Summer');
    expect(parseTitle('é'.repeat(30))).toBe('é'.repeat(30));
    expect(refusal(() => parseTitle('   '))).toBe('INVALID_HIGHLIGHT');
    expect(refusal(() => parseTitle(7))).toBe('INVALID_HIGHLIGHT');
    expect(refusal(() => parseTitle('x'.repeat(31)))).toBe('INVALID_HIGHLIGHT');
  });
});

describe('parseStoryIds', () => {
  it('keeps the order, drops repeats, and needs one to a hundred ids', () => {
    expect(parseStoryIds(['b', 'a', 'b'])).toEqual(['b', 'a']);
    expect(refusal(() => parseStoryIds([]))).toBe('INVALID_HIGHLIGHT');
    expect(refusal(() => parseStoryIds('a'))).toBe('INVALID_HIGHLIGHT');
    expect(refusal(() => parseStoryIds([1]))).toBe('INVALID_HIGHLIGHT');
    expect(refusal(() => parseStoryIds(Array.from({ length: 101 }, (_, i) => `s${i}`)))).toBe(
      'INVALID_HIGHLIGHT',
    );
  });
});

describe('parseCover', () => {
  it('a story cover clears the image, an image clears the story, nulls clear both', () => {
    expect(parseCover({ coverStoryId: 's1' })).toEqual({ coverStoryId: 's1', coverMediaId: null });
    expect(parseCover({ coverMediaId: 'f1' })).toEqual({ coverStoryId: null, coverMediaId: 'f1' });
    expect(parseCover({ coverStoryId: null, coverMediaId: null })).toEqual({
      coverStoryId: null,
      coverMediaId: null,
    });
    // Absent leaves the choice as it is.
    expect(parseCover({})).toEqual({});
  });

  it('refuses both at once and an address in place of a file id', () => {
    expect(refusal(() => parseCover({ coverStoryId: 's1', coverMediaId: 'f1' }))).toBe(
      'INVALID_HIGHLIGHT',
    );
    expect(refusal(() => parseCover({ coverMediaId: 'https://x.test/a.jpg' }))).toBe(
      'INVALID_HIGHLIGHT',
    );
  });
});

describe('the archive cursor', () => {
  it('reads back what it wrote, and refuses one it never wrote', () => {
    const cursor = { expiresAt: AT, id: '0192-abc' };
    expect(decodeArchiveCursor(encodeArchiveCursor(cursor))).toEqual(cursor);
    expect(decodeArchiveCursor(undefined)).toBeUndefined();
    expect(refusal(() => decodeArchiveCursor('bm9wZQ'))).toBe('INVALID_CURSOR');
  });
});

describe('toHighlight', () => {
  it("shows the author's chosen story as the cover, and the choice to the author alone", () => {
    const visible = [story('s1'), story('s2')];
    const own = toHighlight(author, highlight({ coverStoryId: 's2' }), visible);
    expect(own.coverUrl).toContain('file-s2');
    expect(own.coverStoryId).toBe('s2');
    expect(own.itemCount).toBe(2);
    const other = toHighlight(reader, highlight({ coverStoryId: 's2' }), visible);
    expect(other.coverUrl).toContain('file-s2');
    expect(other.coverStoryId).toBeUndefined();
  });

  it('falls back to the first story the reader may see when the chosen one is hidden from them', () => {
    const shown = toHighlight(reader, highlight({ coverStoryId: 's9' }), [story('s1')]);
    expect(shown.coverUrl).toContain('file-s1');
  });

  it('uses an uploaded image over every story, and a text story gives its colour', () => {
    const uploaded = toHighlight(reader, highlight({ coverMediaId: 'upload-1' }), [story('s1')]);
    expect(uploaded.coverUrl).toContain('upload-1');
    const words = toHighlight(reader, highlight(), [
      story('t1', { kind: 'text', mediaId: null, text: 'hi', background: '#112233' }),
    ]);
    expect(words.coverUrl).toBeUndefined();
    expect(words.coverBackground).toBe('#112233');
  });
});
