/**
 * The rules of a story that need no database: what a create request may carry and how it is
 * normalized, and the tray's order.
 */

import { describe, expect, it } from 'bun:test';
import type { HydratedPost, HydratedStory, StoryTrayUser } from '@mention/shared-types';
import {
  orderTray,
  parseCard,
  parseCreateStory,
  parseOverlay,
  sharedPostFor,
} from '../../services/stories/storyService';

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

  it('keeps a video its file, size, length and caption and drops what a text story owns', () => {
    const { story } = parseCreateStory(
      'author',
      {
        kind: 'video',
        mediaId: 'file-1',
        width: 1080.4,
        height: 1920,
        duration: 12.5,
        text: ' A caption ',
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
      text: 'A caption',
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
      scale: 1,
      text: '@friend',
      image: null,
      url: null,
      mediaId: null,
      data: null,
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

describe('a shared post story', () => {
  it('stores the post it names, its card and its colour, and nothing of a picture', () => {
    const { story } = parseCreateStory(
      'author',
      {
        kind: 'post',
        sharedPostId: ' post-1 ',
        card: { x: 0.5, y: 0.45, scale: 0.8, rotation: -10 },
        background: '#5B2A86',
        mediaId: 'file-ignored',
        width: 720,
        text: 'ignored',
      },
      NOW,
    );
    expect(story).toMatchObject({
      kind: 'post',
      sharedPostId: 'post-1',
      cardX: 0.5,
      cardY: 0.45,
      cardScale: 0.8,
      cardRotation: 350,
      background: '#5B2A86',
      mediaId: null,
      width: null,
      text: null,
    });
  });

  it('needs its post; a card off the frame or out of scale is refused, none is centred later', () => {
    expect(refusal(() => parseCreateStory('a', { kind: 'post' }, NOW))).toBe('INVALID_STORY');
    expect(refusal(() => parseCard({ x: 1.2, y: 0.5, scale: 0.8 }))).toBe('INVALID_STORY');
    expect(refusal(() => parseCard({ x: 0.5, y: 0.5, scale: 3 }))).toBe('INVALID_STORY');
    expect(refusal(() => parseCard({ x: 0.5, y: 0.5, scale: 0.1 }))).toBe('INVALID_STORY');
    expect(refusal(() => parseCard('centre'))).toBe('INVALID_STORY');
    expect(parseCard(undefined)).toBeUndefined();
    const { story } = parseCreateStory('a', { kind: 'post', sharedPostId: 'p' }, NOW);
    expect(story).toMatchObject({ cardX: null, cardScale: null });
  });

  it('a picture or a video story names no post', () => {
    const { story } = parseCreateStory(
      'a',
      { kind: 'image', mediaId: 'file-1', sharedPostId: 'post-1' },
      NOW,
    );
    expect(story.sharedPostId).toBeNull();
  });
});

describe('sharedPostFor', () => {
  const post = (media: { id: string; type: 'image' | 'video' }[], text?: string) =>
    ({
      id: 'post-1',
      user: { id: 'clip-author', name: { displayName: 'Clip author' } },
      content: { text, media },
    }) as unknown as HydratedPost;

  it('says only that a post the reader may not read is not available', () => {
    expect(sharedPostFor('post-1', undefined)).toEqual({ id: 'post-1', available: false });
  });

  it('carries the author, the first video before any picture, and the words cut short', () => {
    const shared = sharedPostFor(
      'post-1',
      post(
        [
          { id: 'pic', type: 'image' },
          { id: 'clip', type: 'video' },
        ],
        'x'.repeat(400),
      ),
    );
    expect(shared.available).toBe(true);
    expect(shared.user?.id).toBe('clip-author');
    expect(shared.media?.id).toBe('clip');
    expect(shared.text?.length).toBe(280);
    expect(shared.text?.endsWith('…')).toBe(true);
    expect(sharedPostFor('post-1', post([{ id: 'pic', type: 'image' }])).media?.id).toBe('pic');
    expect(sharedPostFor('post-1', post([])).media).toBeUndefined();
  });

  it('draws a hydrated mention as its label, never the markup', () => {
    const text =
      '[@ShawnT](phaysis@mastodon.coffee) shredded onions, [@@alice@example.social](https://example.social/@alice) #hash mention.org';
    expect(sharedPostFor('post-1', post([], text)).text).toBe(
      'ShawnT shredded onions, @alice@example.social #hash mention.org',
    );
  });

  it('cuts the words after the markup is gone, so the cut never lands inside a mention', () => {
    const text = `${'x'.repeat(270)} [@ShawnT](phaysis@mastodon.coffee) and more`;
    const shared = sharedPostFor('post-1', post([], text));
    expect(shared.text).not.toContain('[@');
    expect(shared.text?.startsWith(`${'x'.repeat(270)} ShawnT`)).toBe(true);
  });
});
