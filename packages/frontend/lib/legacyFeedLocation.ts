/**
 * The original feed address stores a whole descriptor, including any slashes
 * in a generator URI, in one path segment. Carry only that value into the Expo
 * route. A second descriptor or a title in the URL cannot override the path.
 */
export function legacyFeedLocation(path: string): string | undefined {
  const match = /^\/feeds\/view\/([^/?#]+)\/?(?:[?#].*)?$/.exec(path);
  if (!match) return;
  try {
    const descriptor = decodeURIComponent(match[1]);
    if (!isFeedLinkValue(descriptor)) return;
    return `/feeds/view?descriptor=${encodeURIComponent(descriptor)}`;
  } catch {
    // A malformed escape is an unknown route, never a fatal native link.
    return;
  }
}

export function isFeedLinkValue(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !/\p{Cc}/u.test(value);
}
