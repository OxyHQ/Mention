import { create } from 'zustand';

/**
 * The videos the reader chose to open on the watch page. Shared, because the
 * player and the details rail are drawn in different parts of the shell.
 * Whether a video needs opening at all is `utils/postWarning`.
 */
export const useRevealedVideos = create<{ ids: ReadonlySet<string> }>(() => ({ ids: new Set() }));

export function revealVideo(postId: string) {
  useRevealedVideos.setState(({ ids }) => ({ ids: new Set(ids).add(postId) }));
}

export function concealVideo(postId: string) {
  useRevealedVideos.setState(({ ids }) => {
    const next = new Set(ids);
    next.delete(postId);
    return { ids: next };
  });
}
