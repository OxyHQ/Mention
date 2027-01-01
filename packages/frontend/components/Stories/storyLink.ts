import type { StoryLayer } from '@mention/shared-types/story';
import type { Href } from '@/lib/navigation/router';

export type StoryLink = { href: Href } | { url: string };

/** Overlays may name a Mention page or an explicit HTTPS destination. */
export function storyLink(layer: StoryLayer): StoryLink | null {
  const label = layer.text?.trim();
  if (layer.kind === 'link' && layer.url) {
    try {
      const url = new URL(layer.url);
      return url.protocol === 'https:' && !url.username && !url.password ? { url: url.href } : null;
    } catch {
      return null;
    }
  }
  if (!label) return null;
  if (layer.kind === 'mention') {
    const handle = label.replace(/^@/, '');
    if (!handle || /[\s/\\?#%]/.test(handle)) return null;
    return { href: `/@${handle}` };
  }
  if (layer.kind === 'hashtag') {
    const tag = label.replace(/^#/, '');
    if (!tag || tag === '.' || tag === '..') return null;
    return { href: `/hashtag/${encodeURIComponent(tag)}` };
  }
  if (layer.kind === 'location') return { href: `/search?q=${encodeURIComponent(label)}` };
  return null;
}
