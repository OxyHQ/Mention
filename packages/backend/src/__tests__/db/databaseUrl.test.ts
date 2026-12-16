/**
 * `DATABASE_URL` is taken apart by Mention, not by postgres.js.
 *
 * No database: postgres.js resolves its options when the client is built and
 * connects on the first query, so every client here is built, read and ended
 * without one. Those resolved options are the proof that matters — they are
 * what the driver would connect with — so each case checks both what this
 * module parsed and what postgres.js 4 makes of the explicit options and of the
 * canonical url.
 */

import postgres from 'postgres';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalDatabaseUrl, parseDatabaseUrl, resolveDatabaseUrl } from '../../db/databaseUrl';

const clients: postgres.Sql[] = [];

/** What postgres.js resolves from a url and options, without connecting. */
function driverOptions(url: string, options: postgres.Options<Record<string, never>> = {}) {
  const client = postgres(url, { max: 1, ...options });
  clients.push(client);
  return client.options;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(clients.splice(0).map((client) => client.end({ timeout: 0 })));
});

/** A password with every character a url has to encode, built at runtime. */
const AWKWARD_PASSWORD = ['p@ss', 'w:rd/', '?#%', ' +&=', 'é'].join('');

function expectDriverToConnectAs(
  url: string,
  expected: { host: string[]; port: number[]; user: string; pass: string; database: string },
) {
  const resolved = resolveDatabaseUrl(url);
  for (const options of [
    driverOptions(resolved.url),
    driverOptions(resolved.url, resolved.options),
    // The explicit options alone win over a url that says something else.
    driverOptions('postgres://wrong:wrong@elsewhere:1/wrong', resolved.options),
  ]) {
    expect(options).toMatchObject(expected);
  }
}

describe('parseDatabaseUrl', () => {
  it('reads host, port, user, password and database', () => {
    expect(parseDatabaseUrl('postgres://mention:secret@db.internal:6543/mention')).toEqual({
      host: 'db.internal',
      port: 6543,
      user: 'mention',
      password: 'secret',
      database: 'mention',
      ssl: false,
      parameters: [],
    });
  });

  it('accepts postgresql:// as well', () => {
    expect(parseDatabaseUrl('postgresql://u@h/d')).toMatchObject({ host: 'h', user: 'u' });
  });

  it('percent-decodes the password, user and database', () => {
    const url = `postgres://${encodeURIComponent('the user')}:${encodeURIComponent(
      AWKWARD_PASSWORD,
    )}@h/${encodeURIComponent('my db')}`;
    expect(parseDatabaseUrl(url)).toMatchObject({
      user: 'the user',
      password: AWKWARD_PASSWORD,
      database: 'my db',
    });
  });

  it('takes the LAST @ as the end of the credentials, as both postgres.js majors do', () => {
    expect(parseDatabaseUrl('postgres://u:p@ss@h/d')).toMatchObject({
      user: 'u',
      password: 'p@ss',
      host: 'h',
    });
  });

  it('leaves out what a hostless url leaves out, for PGHOST and friends', () => {
    const parsed = parseDatabaseUrl('postgres:///mention_test');
    expect(parsed).toEqual({ database: 'mention_test', ssl: false, parameters: [] });
  });

  it.each([
    ['disable', false],
    ['false', false],
    ['allow', 'allow'],
    ['prefer', 'prefer'],
    ['require', 'require'],
    ['verify-ca', 'verify-full'],
    ['verify-full', 'verify-full'],
  ])('reads sslmode=%s as ssl %j', (mode, ssl) => {
    expect(parseDatabaseUrl(`postgres://u:p@h/d?sslmode=${mode}`).ssl).toBe(ssl);
  });

  it('reads ?ssl=true and ?sslrootcert=system', () => {
    expect(parseDatabaseUrl('postgres://h/d?ssl=true').ssl).toBe(true);
    expect(parseDatabaseUrl('postgres://h/d?sslrootcert=system').ssl).toBe('verify-full');
  });

  it('defaults to no TLS when the url names none', () => {
    expect(parseDatabaseUrl('postgres://u:p@h/d').ssl).toBe(false);
  });

  it('keeps every other parameter as a server setting, last value winning', () => {
    expect(
      parseDatabaseUrl(
        'postgres://h/d?application_name=a&options=-c%20search_path%3Dpublic&application_name=b',
      ).parameters,
    ).toEqual([
      ['options', '-c search_path=public'],
      ['application_name', 'b'],
    ]);
  });

  it.each([
    'user',
    'password',
    'dbname',
    'host',
    'port',
    'sslcert',
    'sslkey',
    'channel_binding',
    'require_auth',
    'query_timeout',
  ])('refuses ?%s=, which postgres.js 4 reads differently from 3.x', (name) => {
    expect(() => parseDatabaseUrl(`postgres://h/d?${name}=x`)).toThrow(`?${name}=`);
  });

  it('refuses an sslmode it does not know, and sslrootcert files', () => {
    expect(() => parseDatabaseUrl('postgres://h/d?sslmode=no-verify')).toThrow(/sslmode/);
    expect(() => parseDatabaseUrl('postgres://h/d?sslrootcert=/ca.pem')).toThrow(/sslrootcert/);
  });

  it('refuses more than one host, another scheme, a fragment and a bad port', () => {
    expect(() => parseDatabaseUrl('postgres://u:p@a:5432,b:5433/d')).toThrow(/more than one host/);
    expect(() => parseDatabaseUrl('mysql://u:p@h/d')).toThrow(/postgres:\/\//);
    expect(() => parseDatabaseUrl('postgres://u:p@h/d#x')).toThrow(/fragment/);
    expect(() => parseDatabaseUrl('postgres://u:p@h:0/d')).toThrow(/port/);
  });

  it('never puts the password in an error', () => {
    const secret = ['hunter', '2', 'xyz'].join('');
    for (const url of [
      `postgres://u:${secret}@h/d?password=${secret}`,
      `postgres://u:${secret}%zz@h/d`,
      `postgres://u:${secret}@h/d?sslmode=bad`,
      `postgres://u:${secret}@a,b/d`,
    ]) {
      let message = '';
      try {
        parseDatabaseUrl(url);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/^DATABASE_URL: /);
      expect(message).not.toContain(secret);
    }
  });
});

describe('what postgres.js 4 connects with', () => {
  it('a plain url', () => {
    expectDriverToConnectAs('postgres://mention:mention@127.0.0.1:5432/mention_ci', {
      host: ['127.0.0.1'],
      port: [5432],
      user: 'mention',
      pass: 'mention',
      database: 'mention_ci',
    });
  });

  it('a percent-encoded password, unchanged, with no port', () => {
    expectDriverToConnectAs(
      `postgres://mention:${encodeURIComponent(AWKWARD_PASSWORD)}@db.example.com/mention`,
      {
        host: ['db.example.com'],
        port: [5432],
        user: 'mention',
        pass: AWKWARD_PASSWORD,
        database: 'mention',
      },
    );
  });

  it('an IPv6 host', () => {
    expectDriverToConnectAs('postgres://u:p@[::1]:6000/d', {
      host: ['::1'],
      port: [6000],
      user: 'u',
      pass: 'p',
      database: 'd',
    });
  });

  it('the TLS mode, whatever PGSSLMODE says', () => {
    vi.stubEnv('PGSSLMODE', 'require');
    const off = resolveDatabaseUrl('postgres://u:p@h/d');
    expect(driverOptions(off.url).ssl).toBe(false);
    expect(driverOptions(off.url, off.options).ssl).toBe(false);

    const on = resolveDatabaseUrl('postgres://u:p@h/d?sslmode=verify-full');
    expect(driverOptions(on.url).ssl).toBe('verify-full');
    expect(driverOptions(on.url, on.options).ssl).toBe('verify-full');
  });

  it('the server settings, as startup parameters', () => {
    const resolved = resolveDatabaseUrl(
      'postgres://u:p@h/d?sslmode=require&application_name=mention.test.ts&options=-c%20x%3D1',
    );
    const options = driverOptions(resolved.url, resolved.options);
    expect(options.ssl).toBe('require');
    expect(options.connection).toMatchObject({
      application_name: 'mention.test.ts',
      options: '-c x=1',
    });
    expect(options.connection).not.toHaveProperty('sslmode');
  });

  it('PGHOST, PGUSER and PGPASSWORD for a hostless url', () => {
    vi.stubEnv('PGHOST', '/tmp/owned-cluster/socket');
    vi.stubEnv('PGPORT', '5433');
    vi.stubEnv('PGUSER', 'owner');
    vi.stubEnv('PGUSERNAME', 'owner');
    vi.stubEnv('PGPASSWORD', 'from-env');
    const resolved = resolveDatabaseUrl('postgres:///mention_owned');
    for (const options of [
      driverOptions(resolved.url),
      driverOptions(resolved.url, resolved.options),
    ]) {
      expect(options).toMatchObject({
        host: ['/tmp/owned-cluster/socket'],
        port: [5433],
        path: '/tmp/owned-cluster/socket/.s.PGSQL.5433',
        user: 'owner',
        pass: 'from-env',
        database: 'mention_owned',
      });
    }
  });

  it('a canonical url that reads back to the same parts', () => {
    const url = `postgres://a%20b:${encodeURIComponent(AWKWARD_PASSWORD)}@h:1/d?sslmode=prefer&x=1`;
    const parsed = parseDatabaseUrl(url);
    expect(parseDatabaseUrl(canonicalDatabaseUrl(parsed))).toEqual(parsed);
  });
});
