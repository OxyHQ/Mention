import type { TFunction } from 'i18next';
import { reelMediaKey, videoIslandReel, type VideoIslandSource } from '../videosIslandData';

const t = ((key: string) => key) as unknown as TFunction;

function reel(metadata: object, text = 'A walk by the harbour'): VideoIslandSource {
  return {
    id: 'p1',
    videoUrl: 'https://cdn.example/v.m3u8',
    mediaId: 'm1',
    content: { text },
    metadata,
    user: { id: 'u1', username: 'ana', name: { displayName: 'Ana' } },
    engagement: { likes: 1, replies: 2, reposts: 3 },
    viewerState: {},
  } as unknown as VideoIslandSource;
}

describe('videoIslandReel: the sensitive-media cover (ReelMediaGate)', () => {
  it('reveals under the key the feed row and the tab use: the media id, else the video', () => {
    expect(reelMediaKey({ mediaId: 'm1', videoUrl: 'v' })).toBe('m1');
    expect(reelMediaKey({ videoUrl: 'v' })).toBe('v');
  });

  it('draws an uncovered reel with its caption', () => {
    const out = videoIslandReel(reel({}), t);
    expect(out).toMatchObject({ concealed: false, warning: '', caption: 'A walk by the harbour' });
  });

  it('covers a concealed reel and keeps its caption when there is no written warning', () => {
    const out = videoIslandReel(reel({ isSensitive: true }), t, undefined, undefined, true);
    expect(out).toMatchObject({ concealed: true, warning: '', caption: 'A walk by the harbour' });
  });

  it("holds the caption back with the video while the author's warning stands", () => {
    const out = videoIslandReel(reel({ spoilerText: ' Spiders ' }), t, undefined, undefined, true);
    expect(out).toMatchObject({
      concealed: true,
      warning: 'Spiders',
      caption: '',
      expandable: false,
    });
  });

  it('shows the caption again once the reel is revealed', () => {
    const out = videoIslandReel(reel({ spoilerText: 'Spiders' }), t, undefined, undefined, false);
    expect(out).toMatchObject({ concealed: false, warning: '', caption: 'A walk by the harbour' });
  });
});
