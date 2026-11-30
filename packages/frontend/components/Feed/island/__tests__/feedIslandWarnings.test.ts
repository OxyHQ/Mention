import type { HydratedPost } from '@mention/shared-types';
import { islandPost } from '../feedIslandData';

function post(metadata: object, extra: object = {}): HydratedPost {
  return {
    id: 'p1',
    user: { id: 'u1', username: 'ana', name: { displayName: 'Ana' } },
    content: { text: 'Look at this https://example.org/a' },
    attachments: {
      media: [
        { id: 'm1', type: 'image', url: 'https://cdn.example/1.jpg', width: 400, height: 300 },
        { id: 'm2', type: 'image', url: 'https://cdn.example/2.jpg', width: 400, height: 300 },
      ],
    },
    metadata: { createdAt: '2026-11-30T10:00:00Z', ...metadata },
    engagement: {},
    viewerState: {},
    ...extra,
  } as unknown as HydratedPost;
}

describe('islandPost: content warnings and sensitive media (PostItem, #2250)', () => {
  it('draws an unwarned post whole, nothing covered', () => {
    const row = islandPost(post({}));
    expect(row.warning).toBeUndefined();
    expect(row.text).not.toBe('');
    expect(row.media.length).toBeGreaterThan(0);
    expect(row.media.every((m) => !m.concealed)).toBe(true);
  });

  it('lets a closed warning stand for the body and every block under it', () => {
    const row = islandPost(post({ spoilerText: 'Spiders' }));
    expect(row).toMatchObject({
      warning: 'Spiders',
      warningOpen: false,
      text: '',
      runs: [],
      media: [],
    });
    expect(row.link).toBeUndefined();
    expect(row.quote).toBeUndefined();
    expect(row.warningLabels?.show).toBeTruthy();
  });

  it('opens the warning as the reader did, with no per-item cover asking again', () => {
    const row = islandPost(post({ spoilerText: 'Spiders', isSensitive: true }), {
      reader: () => ({ contentWarningOpen: true }),
    });
    expect(row).toMatchObject({ warning: 'Spiders', warningOpen: true });
    expect(row.text).not.toBe('');
    expect(row.media.length).toBeGreaterThan(0);
    expect(row.media.every((m) => !m.concealed)).toBe(true);
  });

  it('covers each item of a sensitive post until that item is revealed, under its own id', () => {
    const row = islandPost(post({ isSensitive: true }), {
      reader: () => ({ revealedMedia: { m2: true } }),
    });
    expect(row.warning).toBeUndefined();
    const [first, second] = row.media;
    expect(first).toMatchObject({ concealed: true, key: 'm1' });
    expect(first?.coverTitle).toBeTruthy();
    expect(second?.concealed).toBeFalsy();
  });
});
