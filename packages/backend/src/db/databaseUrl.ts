/**
 * `DATABASE_URL`, read by Mention rather than by the driver.
 *
 * postgres.js 4 reads a url differently from 3.x: `user`, `password`, `dbname`,
 * `host` and `port` in the QUERY now choose the role, database and server the
 * way libpq reads them (3.x sent them to the server as settings), and a handful
 * of other parameters became client options. The production url lives in SSM
 * and nobody here reads it, so instead of trusting that its shape means the same
 * thing to both majors, this module takes the url apart itself and hands the
 * driver what it found:
 *
 * - the identity (host, port, user, password, database) and the TLS mode as
 *   EXPLICIT client options, which postgres.js prefers over anything in a url;
 * - a CANONICAL url rebuilt from those same parts, for the callers that only
 *   take a url (`@oxy.so/db/migrate`'s `runMigrations`). Its query carries only
 *   `sslmode` and parameters both majors read the same way, so there is nothing
 *   left in it for the driver to interpret.
 *
 * The url is read the way postgres.js 3.x read it, so the production url keeps
 * the meaning it has had: credentials are percent-decoded, the path names the
 * database, `sslmode` (or `ssl`) sets TLS, and every other parameter is a server
 * setting sent at connect (`application_name`, `options`, …). A part the url
 * leaves out (`postgres:///db`) stays out, and postgres.js falls back to PGHOST,
 * PGPORT, PGUSER, PGPASSWORD and PGDATABASE exactly as 3.x did.
 *
 * A url that the two majors would read differently, or that no 3.x deploy could
 * have used, is REFUSED with an error naming the part, never the value: identity
 * in the query, client certificate files, more than one host, an sslmode this
 * does not know. A refused url fails the migration task or the boot, which the
 * deploy stops on, rather than connecting somewhere other than where it did.
 */

/** TLS as postgres.js takes it. `verify-ca` verifies like `verify-full` in both majors. */
export type DatabaseSsl = false | true | 'allow' | 'prefer' | 'require' | 'verify-full';

export interface DatabaseConnection {
  /** Absent for a hostless url (`postgres:///db`): the driver reads PGHOST. */
  readonly host?: string;
  readonly port?: number;
  readonly user?: string;
  readonly password?: string;
  /** Absent when the url has no path: the driver reads PGDATABASE, then the user. */
  readonly database?: string;
  /** `false` when the url names no TLS: no deploy of ours sets PGSSL or PGSSLMODE. */
  readonly ssl: DatabaseSsl;
  /** Every other query parameter, in url order: server settings sent at connect. */
  readonly parameters: ReadonlyArray<readonly [string, string]>;
}

/** The explicit options postgres.js prefers over any url. Absent parts are left out. */
export interface DatabaseClientOptions {
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl: DatabaseSsl;
}

const PROTOCOLS = new Set(['postgres:', 'postgresql:']);

/**
 * Query parameters postgres.js 4 reads as identity, certificates or client
 * options while 3.x sent them to the server as settings (where the server
 * refuses all of them but `user`). A url carrying one changes meaning between
 * the majors, so it is refused rather than guessed at.
 */
const REFUSED_PARAMETERS = new Set([
  'host',
  'hostaddr',
  'port',
  'user',
  'password',
  'dbname',
  'sslcert',
  'sslkey',
  'channel_binding',
  'require_auth',
  'min',
  'queue_timeout',
  'query_timeout',
  'cancel_timeout',
  'scheduler',
  'infer',
  'slot',
]);

const SSL_MODES = new Map<string, DatabaseSsl>([
  ['disable', false],
  ['false', false],
  ['allow', 'allow'],
  ['prefer', 'prefer'],
  ['require', 'require'],
  ['verify-ca', 'verify-full'],
  ['verify-full', 'verify-full'],
  ['true', true],
]);

function refuse(reason: string): never {
  throw new Error(`DATABASE_URL: ${reason}`);
}

/** Percent-decode one part, naming the part (never its value) when it is malformed. */
function decodePart(part: string, value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return refuse(`the ${part} is not valid percent-encoding`);
  }
}

function readSsl(value: string): DatabaseSsl {
  const ssl = SSL_MODES.get(value);
  if (ssl === undefined) {
    return refuse(
      `sslmode ${JSON.stringify(value)} is not one of ${[...SSL_MODES.keys()].join(', ')}`,
    );
  }
  return ssl;
}

/**
 * Take a `postgres://` url apart. Throws, naming the offending part and never
 * echoing a value that could be a secret, when the url is one this refuses.
 */
export function parseDatabaseUrl(url: string): DatabaseConnection {
  const scheme = /^([a-z]+:)\/\//i.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined || !PROTOCOLS.has(scheme)) {
    return refuse('must start with postgres:// or postgresql://');
  }
  const rest = url.slice(scheme.length + 2);
  const authority = rest.slice(0, rest.search(/[/?#]|$/));
  if (authority.slice(authority.lastIndexOf('@') + 1).includes(',')) {
    return refuse('names more than one host, which this does not support');
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse('is not a valid url');
  }
  if (parsed.hash !== '') return refuse('has a #fragment, which no postgres url has');

  let ssl: DatabaseSsl = false;
  const parameters: Array<readonly [string, string]> = [];
  for (const [name, value] of parsed.searchParams) {
    if (REFUSED_PARAMETERS.has(name)) {
      return refuse(
        `?${name}= means different things to postgres.js 3 and 4; put the host, port, user, ` +
          'password and database in the url itself, and the rest in the PG_* settings',
      );
    }
    if (name === 'sslmode' || name === 'ssl') {
      ssl = readSsl(value);
    } else if (name === 'sslrootcert') {
      if (value !== 'system') return refuse('?sslrootcert= other than "system" is not supported');
      ssl = 'verify-full';
    } else {
      const existing = parameters.findIndex(([seen]) => seen === name);
      if (existing !== -1) parameters.splice(existing, 1);
      parameters.push([name, value]);
    }
  }

  const host = decodePart('host', parsed.hostname);
  let port: number | undefined;
  if (parsed.port !== '') {
    port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return refuse('port is not valid');
  }
  const user = decodePart('user', parsed.username);
  const password = decodePart('password', parsed.password);
  const database = decodePart('database', parsed.pathname.replace(/^\//, ''));

  return {
    ...(host !== '' ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(user !== '' ? { user } : {}),
    ...(password !== '' ? { password } : {}),
    ...(database !== '' ? { database } : {}),
    ssl,
    parameters,
  };
}

/** The explicit client options for a parsed url; postgres.js takes these over any url. */
export function databaseClientOptions(connection: DatabaseConnection): DatabaseClientOptions {
  const { host, port, user, password, database, ssl } = connection;
  return {
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(user !== undefined ? { user } : {}),
    ...(password !== undefined ? { password } : {}),
    ...(database !== undefined ? { database } : {}),
    ssl,
  };
}

function sslParameter(ssl: DatabaseSsl): readonly [string, string] {
  if (ssl === false) return ['sslmode', 'disable'];
  if (ssl === true) return ['ssl', 'true'];
  return ['sslmode', ssl];
}

/**
 * The same connection as a url with nothing left for the driver to interpret:
 * identity in the authority and path, percent-encoded; `sslmode` stated even
 * when off, so PGSSLMODE (which 4.x reads and 3.x did not) cannot turn it on;
 * then the server settings.
 */
export function canonicalDatabaseUrl(connection: DatabaseConnection): string {
  const { host, port, user, password, database, ssl, parameters } = connection;
  const credentials =
    user === undefined && password === undefined
      ? ''
      : `${encodeURIComponent(user ?? '')}${
          password === undefined ? '' : `:${encodeURIComponent(password)}`
        }@`;
  const query = new URLSearchParams([sslParameter(ssl), ...parameters].map(([k, v]) => [k, v]));
  return (
    `postgres://${credentials}${host === undefined ? '' : encodeHost(host)}` +
    `${port === undefined ? '' : `:${port}`}/${encodeURIComponent(database ?? '')}?${query}`
  );
}

/** A host as an authority: IPv6 keeps its brackets; anything else is percent-encoded. */
function encodeHost(host: string): string {
  return /^\[[0-9a-f:.]+\]$/i.test(host) ? host : encodeURIComponent(host);
}

/** Both forms of one `DATABASE_URL`: explicit options and the canonical url. */
export interface ResolvedDatabaseUrl {
  readonly url: string;
  readonly options: DatabaseClientOptions;
}

export function resolveDatabaseUrl(url: string): ResolvedDatabaseUrl {
  const connection = parseDatabaseUrl(url);
  return { url: canonicalDatabaseUrl(connection), options: databaseClientOptions(connection) };
}
