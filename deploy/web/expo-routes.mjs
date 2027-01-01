/** Keep the web document shell and the Expo navigation check on the same
 * file conventions. Route groups select a stack but contribute no URL segment. */
export function routePattern(appRelative, webOnly = false) {
  const path = appRelative.replaceAll('\\', '/');
  if (
    !/\.[jt]sx?$/.test(path) ||
    /(?:^|\/)(?:__[^/]+__\/|_layout\.|\+)|\.(?:test|spec|d)\.[jt]sx?$/.test(path) ||
    (webOnly && /\.(?:ios|android|native)\.[jt]sx?$/.test(path))
  )
    return null;

  const parts = path.replace(/(?:\.(?:web|native|ios|android))?\.[jt]sx?$/, '').split('/');
  if (parts.at(-1) === 'index') parts.pop();
  const segments = [];
  for (const value of parts) {
    if (/^\(.+\)$/.test(value)) {
      segments.push({ kind: 'group', value });
      continue;
    }
    // Mention's root [username] file also hosts unknown URL handling.
    // A static miss such as /missing must never pass as a profile.
    const rootHandle = value === '[username]' && segments.every((part) => part.kind === 'group');
    const kind =
      rootHandle || /^@\[\w+\]$/.test(value)
        ? 'handle'
        : /^\[\.\.\.\w+\]$/.test(value)
          ? 'rest'
          : /^\[\[\w+\]\]$/.test(value)
            ? 'optional'
            : /^\[\w+\]$/.test(value)
              ? 'param'
              : 'static';
    segments.push({ kind, value });
  }
  return segments;
}

export function routePatterns(files) {
  const patterns = new Set();
  for (const file of files) {
    const route = routePattern(file, true);
    if (!route) continue;
    let path = '';
    for (const { kind, value } of route) {
      if (kind === 'group') continue;
      if (kind === 'optional') path += '(?:/[^/]+)?';
      else if (kind === 'handle') path += '/(?:@|%40)[^/]+';
      else if (kind === 'rest') path += '/.+';
      else if (kind === 'param') path += '/[^/]+';
      else path += `/${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;
    }
    patterns.add(path || '/');
  }
  return [...patterns].sort();
}
