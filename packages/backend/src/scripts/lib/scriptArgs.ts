/**
 * A one-shot run's options come from its command line and nowhere else:
 * `--name=value`, or a bare `--name` for `true`.
 *
 * They used to be environment variables, so a variable left on a task definition
 * silently changed what a run did (or turned a preview into a write). Those names
 * are now refused: a run that finds one stops before doing anything.
 */

type Environment = Readonly<Record<string, string | undefined>>;

/** Names a one-shot script used to read, and the argument that replaced each. */
export const RETIRED_SCRIPT_ENV = [
  'ALL_POSTS',
  'BACKFILL_AFTER_ID',
  'BACKFILL_ANCESTORS',
  'BACKFILL_APPLY',
  'BACKFILL_BACKOFF_MAX_MS',
  'BACKFILL_CONCURRENCY',
  'BACKFILL_DELETE_GONE',
  'BACKFILL_DRY_RUN',
  'BACKFILL_LOAD_BACKOFF_MS',
  'BACKFILL_LOCK_TIMEOUT_MS',
  'BACKFILL_MAX',
  'BACKFILL_MAX_ACTIVE_QUERIES',
  'BACKFILL_MAX_PAGES_PER_SECOND',
  'BACKFILL_MAX_SLOW_BATCHES',
  'BACKFILL_PAGE_PAUSE_MS',
  'BACKFILL_PAGE_SIZE',
  'BACKFILL_PAUSE_MS',
  'BACKFILL_ROWS_PER_SECOND',
  'BACKFILL_SLOW_BATCH_MS',
  'BACKFILL_SLOW_FACTOR',
  'BACKFILL_STATEMENT_TIMEOUT_MS',
  'BACKFILL_WINDOW_UTC',
  'BACKFILL_WRITE_BATCH_SIZE',
  'BATCH_POSTS',
  'BATCH_SIZE',
  'BEFORE',
  'BLOCKLIST_MIN_SOURCES',
  'BLOCKLIST_PROPOSAL_ACTION',
  'BLOCKLIST_PROPOSAL_DOMAIN',
  'BLOCKLIST_PROPOSAL_REASON',
  'BLOCKLIST_PROPOSAL_REVIEWER',
  'BLOCKLIST_REPORT_LIMIT',
  'BLOCKLIST_SOURCES',
  'BLOCKLIST_SOURCE_TIMEOUT_MS',
  'COMPLETE_AFTER',
  'COMPLETE_DRY_RUN',
  'COMPLETE_MAX',
  'CONFIRM_ADMIN_MUTATION',
  'DAYS',
  'DRY_RUN',
  'ERASE_DRY_RUN',
  'ERASE_OXY_USER_ID',
  'ERASE_USERNAME',
  'FEDERATION_REVIEW_AFTER_ID',
  'FEDERATION_REVIEW_LIMIT',
  'IMPORT_ACCOUNT',
  'IMPORT_BATCH_ID',
  'IMPORT_DRY_RUN',
  'IMPORT_MANIFEST_URL',
  'IMPORT_OPERATOR_OXY_USER_ID',
  'IMPORT_TARGET_OXY_USER_ID',
  'IMPORT_TARGET_USERNAME',
  'INCLUDE_EXISTING',
  'INSPECT_ACTOR_URI',
  'INSPECT_CANONICAL_ACCT',
  'INSPECT_TRANSPORT_ACCT',
  'MAX_DELIVERY_BACKLOG',
  'MAX_POSTS',
  'MAX_RUNTIME_MS',
  'MEDIA_EDGE_PURGE_DOMAINS',
  'MEDIA_EDGE_PURGE_URLS',
  'MODE',
  'MOVE_ACCOUNTS',
  'MOVE_LOG_PATH',
  'MOVE_TARGET_DOMAIN',
  'PAUSE_MS',
  'PURGE_ACTOR_LIMIT',
  'PURGE_ACTOR_URI',
  'PURGE_BATCH_LIMIT',
  'PURGE_BATCH_SIZE',
  'PURGE_DOMAIN',
  'PURGE_DRY_RUN',
  'PURGE_LIMIT',
  'PURGE_MAX',
  'PURGE_MAX_PASSES',
  'PURGE_MIN_TOMBSTONE_DAYS',
  'PURGE_OXY_USER_ID',
  'PURGE_POST_LIMIT',
  'REPAIR_ACTOR_URI',
  'REPAIR_AFTER_ID',
  'REPAIR_BATCH_SIZE',
  'REPAIR_BEFORE_ID',
  'REPAIR_CONCURRENCY',
  'REPAIR_DEPTH',
  'REPAIR_FAILURE_SAMPLE_SIZE',
  'REPAIR_LIMIT',
  'REPAIR_NOTE_TIMEOUT_MS',
  'REPAIR_POST_IDS',
  'REPAIR_RESET_CURSOR',
  'REPAIR_SAMPLE_SIZE',
  'REPAIR_START_AFTER_ID',
  'RESET_CURSOR',
  'RETENTION_BATCH_SIZE',
  'RETENTION_EDGE_UNKNOWN_TTL_DAYS',
  'RETENTION_KEEP_NEWEST_PER_FOLLOWED_AUTHOR',
  'RETENTION_LIMIT',
  'RETENTION_PHASES',
  'RETENTION_POST_MAX_AGE_DAYS',
  'RETENTION_SLOW_BATCH_MS',
  'RETENTION_START_AT',
  'RETENTION_WINDOW_UTC',
  'RETRY_FAILED',
  'SAMPLE_POST_IDS',
  'SINCE',
  'START_AFTER_ID',
  'STRIP_DRY_RUN',
  'STRIP_MAX',
] as const;

/** Throw when any of `names` is set, even to an empty string. */
export function refuseRetiredScriptEnv(
  env: Environment = process.env,
  names: readonly string[] = RETIRED_SCRIPT_ENV,
): void {
  const set = names.filter((name) => env[name] !== undefined);
  if (set.length === 0) return;
  throw new Error(
    `Retired one-shot environment variable(s) set: ${set.join(', ')}. ` +
      'Run options are command-line arguments (--name=value); unset the variable(s).',
  );
}

/** The value of `--name` on this command line (`'true'` for a bare flag). */
export function scriptArg(
  name: string,
  argv: readonly string[] = process.argv.slice(2),
): string | undefined {
  const bare = `--${name}`;
  const prefix = `${bare}=`;
  const found = argv.find((arg) => arg === bare || arg.startsWith(prefix));
  if (found === undefined) return undefined;
  return found === bare ? 'true' : found.slice(prefix.length);
}

export type ScriptArgs<Name extends string> = Readonly<Partial<Record<Name, string>>>;

/**
 * Every argument of a run, refusing anything it does not name: a misspelled
 * `--dry-run` must stop the run, not leave it on its default. `--confirm` (read by
 * `assertAdminMutationAllowed`) is accepted everywhere.
 */
export function parseScriptArgs<const Name extends string>(
  names: readonly Name[],
  argv: readonly string[] = process.argv.slice(2),
  env: Environment = process.env,
): ScriptArgs<Name> {
  refuseRetiredScriptEnv(env);
  const allowed = new Set<string>([...names, 'confirm']);
  const args: Partial<Record<string, string>> = {};
  for (const arg of argv) {
    const match = /^--([a-z0-9-]+)(?:=([\s\S]*))?$/.exec(arg);
    const name = match?.[1];
    if (!name || !allowed.has(name)) {
      throw new Error(
        `Unknown argument "${arg}". Accepted: ${[...allowed].map((n) => `--${n}`).join(' ')}`,
      );
    }
    if (args[name] !== undefined) throw new Error(`--${name} was given twice`);
    args[name] = match?.[2] ?? 'true';
  }
  return args as ScriptArgs<Name>;
}

/** A boolean argument: `true` or `false`, nothing else; `fallback` when absent. */
export function booleanArg(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`--${name} must be true or false, got "${value}"`);
}
