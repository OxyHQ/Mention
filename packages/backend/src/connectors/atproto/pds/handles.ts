/**
 * Bluesky handles of Mention's own accounts: `<label>.mention.earth`
 * (docs/bluesky-native.md#handles).
 *
 * The label is derived from the Oxy username, which is ASCII letters and digits
 * joined by single `-` or `_` (`USERNAME_PATTERN` in `@oxy.so/contracts`). A
 * handle label is a DNS label: lower case, letters, digits and `-`. So the
 * derivation is lower-casing and `_` → `-`; the username rule already keeps a
 * separator off both ends and never doubles one.
 *
 * Two usernames can reach the same label (`a_b` and `a-b`, or a difference of
 * case). The label is then claimed in order: the first account keeps it, the next
 * gets `<label>-2`, then `-3`. The claim itself is the unique index on
 * `atproto_accounts.handle`; this module only proposes candidates.
 */

/** The domain every handle lives under. mention.earth serves nothing else. */
export const HANDLE_DOMAIN = 'mention.earth';

/**
 * Labels never given to an account: the hosts mention.earth already serves
 * with their own DNS records (`api`, `mcp`, `cloud`, `shell`, `auth`, `www`; a
 * handle there could never resolve), and names a reader would take for the
 * service itself. A reserved host is also never answered by the handle-host
 * middleware, so `api.mention.earth` keeps reaching the API.
 *
 * `mention` is not reserved: no host of that name exists (no DNS record, no ALB
 * rule), and the official `@mention` account IS the service, so
 * `mention.mention.earth` is its handle. Usernames are unique, so nobody else can
 * reach that label.
 */
export const RESERVED_HANDLE_LABELS: ReadonlySet<string> = new Set([
  'www',
  'api',
  'mcp',
  'cloud',
  'shell',
  'auth',
  'pds',
  'admin',
  'mail',
  'support',
  'help',
  'status',
  'about',
  'bsky',
  'atproto',
]);

/** The longest DNS label. */
const MAX_LABEL_LENGTH = 63;

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** True when `label` is a DNS label a handle may use (reserved or not). */
export function isValidHandleLabel(label: string): boolean {
  return label.length <= MAX_LABEL_LENGTH && LABEL_PATTERN.test(label);
}

/**
 * The label a username maps to before any collision, or null when the username
 * cannot be one (it is not a valid Oxy username).
 */
export function handleLabelForUsername(username: string): string | null {
  const label = username.trim().toLowerCase().replaceAll('_', '-');
  return isValidHandleLabel(label) ? label : null;
}

/**
 * The `attempt`-th label to try for `username` (1 is the first): the plain
 * label, then `-2`, `-3`… (a reserved label starts at `-2`). The base is
 * shortened so the label stays within 63 characters. Null when the username has
 * no label.
 */
export function handleLabelCandidate(username: string, attempt: number): string | null {
  const base = handleLabelForUsername(username);
  if (!base || !Number.isInteger(attempt) || attempt < 1) return null;
  // A reserved base never stands alone, so its first attempt is already `-2`.
  const n = RESERVED_HANDLE_LABELS.has(base) ? attempt + 1 : attempt;
  if (n === 1) return base;
  const suffix = `-${n}`;
  const trimmed = base.slice(0, MAX_LABEL_LENGTH - suffix.length).replace(/-+$/, '');
  return `${trimmed}${suffix}`;
}

/** The full handle for a label. */
export function handleForLabel(label: string): string {
  return `${label}.${HANDLE_DOMAIN}`;
}

/**
 * The handle a request's `Host` names, when it is an account's handle host: one
 * valid, non-reserved label directly under mention.earth. Null for the apex, a
 * reserved host (`api.mention.earth`), a deeper name, or any other domain.
 */
export function handleOfHost(host: string | undefined): string | null {
  if (!host) return null;
  const name = host.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  const suffix = `.${HANDLE_DOMAIN}`;
  if (!name.endsWith(suffix)) return null;
  const label = name.slice(0, -suffix.length);
  if (!isValidHandleLabel(label) || RESERVED_HANDLE_LABELS.has(label)) return null;
  return handleForLabel(label);
}
