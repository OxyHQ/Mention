/** Only the route itself owns the shell. A similarly named profile does not. */
export function isWelcomePath(pathname: string) {
  return pathname === '/welcome' || pathname === '/welcome/';
}

type WebAddress = Pick<Location, 'pathname' | 'search' | 'hash'>;

/** Keep the original query and fragment only when the address belongs to the current screen. */
export function welcomeReturnPath(pathname: string, address?: WebAddress) {
  return welcomeDestination(
    address?.pathname === pathname ? pathname + address.search + address.hash : pathname,
  );
}

// Validate the decoded path, then return its original spelling. Escapes inside
// the destination's own query (such as %26 in a media URL) belong to that URL.
export function welcomeDestination(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/')) return '/';
  try {
    const decoded = decodeURIComponent(next);
    const path = decoded.split(/[?#]/, 1)[0] ?? '';
    if (path.startsWith('//') || path.includes('\\') || /[\p{Cc}\ufffd]/u.test(decoded)) return '/';
    // Match the router's dot-segment normalization without rewriting the query or hash.
    const { pathname } = new URL(path, 'https://placeholder.invalid');
    if (pathname.startsWith('//') || isWelcomePath(pathname)) return '/';
    return next;
  } catch {
    return '/';
  }
}
