export function clipAddress(postId: string, mediaIndex?: number): `/clips/${string}` {
  const base = `/clips/${encodeURIComponent(postId)}` as const;
  return mediaIndex === undefined ? base : `${base}/${mediaIndex}`;
}

/** Mirror the active reel in the current tab's URL without navigating again. */
export function activeClipLocation(href: string, postId: string, mediaIndex: number) {
  const url = new URL(href);
  if (url.pathname !== '/clips' && url.pathname !== '/clips/') return;
  if (
    url.searchParams.get('postId') === postId &&
    url.searchParams.get('mediaIndex') === String(mediaIndex)
  )
    return;
  url.searchParams.set('postId', postId);
  url.searchParams.set('mediaIndex', String(mediaIndex));
  return url.href;
}

export function clipTarget(postId: string, mediaIndex?: number) {
  return {
    pathname: '/clips',
    params: mediaIndex === undefined ? { postId } : { postId, mediaIndex: String(mediaIndex) },
  } as const;
}

export function clipsDestination(target?: readonly string[] | string) {
  const segments = typeof target === 'string' ? target.split('/') : target;
  if (!segments?.length || segments.length > 2) return '/clips';
  const [postId, index] = segments;
  if (!postId || /[/\\?#\s]/.test(postId) || postId === '.' || postId === '..') return '/clips';
  if (index !== undefined && (!/^\d+$/.test(index) || !Number.isSafeInteger(Number(index)))) {
    return '/clips';
  }
  return clipTarget(postId, index === undefined ? undefined : Number(index));
}
