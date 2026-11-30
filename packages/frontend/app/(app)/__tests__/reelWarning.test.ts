import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The reel draws, prefetches and hands to the OS the videos it holds, so each of
 * those has to ask whether the slide is still behind its warning. The gate and
 * the list of covered posts are exercised in
 * `components/videos/__tests__/ReelMediaGate.test.tsx`; this asserts the screen
 * is wired to them.
 */
const screen = readFileSync(join(__dirname, '..', '(tabs)', 'videos.tsx'), 'utf8');

describe('the reel and warned videos', () => {
  it('puts both the surface and the poster behind the gate', () => {
    const gated = screen.match(/<ReelMediaGate\b[\s\S]*?<\/ReelMediaGate>/)?.[0] ?? '';
    expect(gated).toContain('<ActiveVideoSurface');
    expect(gated).toContain('<ReelPoster');
    // No surface is mounted outside it.
    expect(screen.match(/<ActiveVideoSurface\b/g)).toHaveLength(1);
  });

  it('prefetches no covered poster', () => {
    expect(screen).toContain('posterUrl && !concealedIds.has(posts[i].id)');
  });

  it('keeps covered videos out of the Picture-in-Picture session and off the lock screen', () => {
    expect(screen).toContain('items: sessionPosts,');
    expect(screen).toContain('artwork: nowPlayingConcealed ? undefined : nowPlaying.posterUrl');
  });
});
