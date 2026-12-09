/**
 * The rules of a story that need no database: what a create request may carry and how it is
 * normalized, and the tray's order.
 */

import { describe, expect, it } from 'bun:test';
import type { HydratedStory, StoryTrayUser } from '@mention/shared-types';
import { orderTray, parseCreateStory, parseOverlay } from '../../services/stories/storyService';

const NOW = new Date('2026-12-09T12:00:00.000Z');

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code ?? 'unknown';
  }
  return 'accepted';
}

describe('parseCreateStory', () => {
  it('stores a text story with its colour and a 24-hour life', () => {
    const { story, overlays } = parseCreateStory(
      'author',
      { kind: 'text', text: '  hello  ', background: '#A1B2C3' },
      NOW,
    );
    expect(story).toMatchObject({
      oxyUserId: 'author',
      kind: 'text',
      text: 'hello',
      background: '#A1B2C3',
      mediaId: null,
      fit: 'cover',
      audience: 'everyone',
    });
    expect(story.expiresAt.toISOString()).toBe('2026-12-10T12:00:00.000Z');
    expect(overlays).toEqual([]);
  });

  it('keeps a video its file, size and length and drops what a text story owns', () => {
    const { story } = parseCreateStory(
      'author',
      {
        kind: 'video',
        mediaId: 'file-1',
        width: 1080.4,
        height: 1920,
        duration: 12.5,
        text: 'ignored',
        background: '#000000',
        audience: 'close_friends',
        fit: 'contain',
      },
      NOW,
    );
    expect(story).toMatchObject({
      kind: 'video',
      mediaId: 'file-1',
      width: 1080,
      height: 1920,
      durationSec: 12.5,
      text: null,
      background: null,
      audience: 'close_friends',
      fit: 'contain',
    });
  });

  it('refuses what is missing or malformed', () => {
    expect(refusal(() => parseCreateStory('a', { kind: 'image' }))).toBe('INVALID_STORY');
    expect(refusal(() => parseCreateStory('a', { kind: 'text' }))).toBe('INVALID_STORY');
    expect(
      refusal(() => parseCreateStory('a', { kind: 'image', mediaId: 'https://evil.test/x.png' })),
    ).toBe('INVALID_STORY');
    expect(
      refusal(() => parseCreateStory('a', { kind: 'text', text: 'x', background: 'red' })),
    ).toBe('INVALID_STORY');
    expect(
      refusal(() =>
        parseCreateStory('a', { kind: 'text', text: 'x', audience: 'friends' as 'everyone' }),
      ),
    ).toBe('INVALID_STORY');
    expect(refusal(() => parseCreateStory('a', { kind: 'text', text: 'x'.repeat(501) }))).toBe(
      'INVALID_STORY',
    );
  });
});

describe('parseOverlay', () => {
  it('keeps only the fields its kind owns and turns the angle into 0..360', () => {
    expect(
      parseOverlay(
        {
          kind: 'mention',
          x: 0.25,
          y: 1,
          text: '@friend',
          mentionedUserId: 'friend',
          url: 'https://example.com',
          rotation: -90,
        },
        0,
      ),
    ).toEqual({
      kind: 'mention',
      x: 0.25,
      y: 1,
      rotation: 270,
      text: '@friend',
      image: null,
      url: null,
      mentionedOxyUserId: 'friend',
    });
  });

  it('refuses a layer off the frame, a link that is not https and a mention of nobody', () => {
    expect(refusal(() => parseOverlay({ kind: 'text', x: 1.5, y: 0, text: 'x' }, 0))).toBe(
      'INVALID_STORY',
    );
    expect(
      refusal(() => parseOverlay({ kind: 'link', x: 0, y: 0, url: 'javascript:alert(1)' }, 0)),
    ).toBe('INVALID_STORY');
    expect(refusal(() => parseOverlay({ kind: 'link', x: 0, y: 0, url: 'http://a.test' }, 0))).toBe(
      'INVALID_STORY',
    );
    expect(refusal(() => parseOverlay({ kind: 'mention', x: 0, y: 0, text: '@x' }, 0))).toBe(
      'INVALID_STORY',
    );
  });
});

function trayUser(id: string, createdAt: string, opts: Partial<StoryTrayUser> = {}): StoryTrayUser {
  const item = { id: `${id}-1`, createdAt } as HydratedStory;
  return {
    user: { id, name: { displayName: id } },
    items: [item],
    isOwn: false,
    closeFriends: false,
    allSeen: false,
    ...opts,
  };
}

describe('orderTray', () => {
  it('puts the reader first, then unseen before seen, then the newest story first', () => {
    const ordered = orderTray([
      trayUser('seen-new', '2026-12-09T11:00:00Z', { allSeen: true }),
      trayUser('unseen-old', '2026-12-09T08:00:00Z'),
      trayUser('me', '2026-12-09T07:00:00Z', { isOwn: true, allSeen: true }),
      trayUser('unseen-new', '2026-12-09T10:00:00Z'),
      trayUser('seen-old', '2026-12-09T06:00:00Z', { allSeen: true }),
    ]);
    expect(ordered.map((user) => user.user.id)).toEqual([
      'me',
      'unseen-new',
      'unseen-old',
      'seen-new',
      'seen-old',
    ]);
  });
});
