/**
 * The one spelling of a host that instance policy compares: what a URL parser
 * would connect to, without the root's trailing dot.
 *
 * `evil.example.`, `EVIL.example`, `evil。example` and `evil.example:443` all
 * reach `evil.example`, so a block or an "is this ours" test that compares the
 * text as it arrived is walked around by any of them. A value that is not a host
 * comes back lower-cased and otherwise as it was: it names nothing in any list.
 */
export function canonicalHost(host: string): string {
  const value = host.trim();
  let parsed = value;
  // A path, a user or a query would make the parser read another host out of it.
  if (value && !/[/\\@?#]/.test(value) && URL.canParse(`https://${value}`)) {
    parsed = new URL(`https://${value}`).hostname;
  }
  return withoutTrailingDots(parsed.toLowerCase());
}

/** A loop, not `/\.+$/`: that expression is quadratic on a long run of dots. */
function withoutTrailingDots(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '.') end -= 1;
  return value.slice(0, end);
}
