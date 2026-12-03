/**
 * Take federated media off Cloudflare's edge by hand: the operator's way in to
 * the same purge the backend makes after a moderation restrict, a blocked
 * domain or an erasure (`services/media/mediaEdgePurge.ts`). For checking the
 * `/media/*` Cache Rule end to end, and for an urgent removal that cannot wait.
 *
 * It names exactly the tags the proxy's responses carry, on every configured
 * zone (both API hosts, `config.edgePurge.mediaZones`), and calls
 * Cloudflare directly, in the call sizes the queue uses. It needs no database
 * and no queue: only the purge token.
 *
 * ENV
 *   --urls     comma-separated remote media URLs (the `url` the proxy is asked for)
 *   --domains  comma-separated remote domains (each with its subdomains)
 *   --dry-run                   a plan unless exactly `0` or `false`: prints the tags and calls, sends nothing
 *   --confirm    must equal `purgeFederatedMediaEdge` for a live run
 *   CLOUDFLARE_PURGE_TOKEN    live run only (SSM `/oxy/mention/CLOUDFLARE_PURGE_TOKEN`); never printed
 *
 * A live run needs NODE_ENV=production (the purge is off elsewhere).
 *
 *   bun packages/backend/src/scripts/purgeFederatedMediaEdge.ts \
 *     --urls='https://files.example/a.jpg'
 */
import { config } from '../config';
import {
  mediaEdgePurgeZoneIds,
  planMediaEdgePurge,
  runMediaEdgePurge,
} from '../services/media/mediaEdgePurge';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'purgeFederatedMediaEdge';

function list(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

/** A plan unless the operator says otherwise, in one of two spellings. */
export function isDryRun(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return !(normalized === '0' || normalized === 'false');
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['dry-run', 'urls', 'domains']);
  const dryRun = isDryRun(args['dry-run']);
  const urls = list(args.urls);
  const domains = list(args.domains);
  if (urls.length === 0 && domains.length === 0) {
    throw new Error('Name --urls or --domains.');
  }
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });

  const plan = planMediaEdgePurge({ urls, domains });
  console.log(
    JSON.stringify(
      {
        dryRun,
        zones: mediaEdgePurgeZoneIds(),
        tags: plan.tags,
        calls: plan.calls.map((call) => ({ zoneId: call.zoneId, tags: call.tags.length })),
      },
      null,
      2,
    ),
  );
  if (dryRun) return;
  if (!config.edgePurge.enabled) {
    throw new Error(
      'The purge is off: run it with NODE_ENV=production and CLOUDFLARE_PURGE_TOKEN.',
    );
  }
  // In order, one at a time: the queue's pacing exists for bulk, and a hand run is small.
  for (const call of plan.calls) {
    await runMediaEdgePurge(call.zoneId, call.tags, 'media_moderation');
    console.log(`purged ${call.tags.length} tag(s) in zone ${call.zoneId}`);
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
}
