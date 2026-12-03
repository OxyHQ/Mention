import { refuseRetiredScriptEnv, scriptArg } from './scriptArgs';

export const ADMIN_MUTATION_CONFIRMATION_ARG = 'confirm';

/**
 * The one confirmation still read from the environment: oxy-infra's hourly
 * `mention-video-metadata` schedule sets `CONFIRM_ADMIN_MUTATION` on its command.
 * Delete this once that command passes `--confirm=backfillMediaMetadata`.
 */
const ENV_CONFIRMED_SCHEDULE = 'backfillMediaMetadata';

type ScriptEnvironment = Readonly<Record<string, string | undefined>>;

interface AdminMutationGuardOptions {
  scriptName: string;
  dryRun: boolean;
  argv?: readonly string[];
  environment?: ScriptEnvironment;
}

/**
 * Refuse an administrative script's mutating mode in every environment unless
 * the operator confirms the exact script name on the command line
 * (`--confirm=<scriptName>`). This deliberately does not trust NODE_ENV: a
 * production URI can be paired with the wrong environment label. Read-only
 * previews remain usable without it.
 */
export function assertAdminMutationAllowed({
  scriptName,
  dryRun,
  argv = process.argv.slice(2),
  environment = process.env,
}: AdminMutationGuardOptions): void {
  const scheduled = scriptName === ENV_CONFIRMED_SCHEDULE;
  // A confirmation left on a task definition must not confirm anything.
  if (!scheduled) refuseRetiredScriptEnv(environment, ['CONFIRM_ADMIN_MUTATION']);
  if (dryRun) return;
  if (scheduled && environment.CONFIRM_ADMIN_MUTATION?.trim() === scriptName) return;

  if (scriptArg(ADMIN_MUTATION_CONFIRMATION_ARG, argv)?.trim() === scriptName) return;

  throw new Error(
    `[${scriptName}] refusing a mutating administrative run. ` +
      `Run the script in dry-run/inspect mode first, then pass ` +
      `--${ADMIN_MUTATION_CONFIRMATION_ARG}=${scriptName} for the reviewed live run.`,
  );
}
