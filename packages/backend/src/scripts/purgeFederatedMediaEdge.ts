/**
 * Take federated media off Cloudflare's edge by hand: the operator's way in to
 * the same purge the backend makes after a moderation restrict, a blocked
 * domain or an erasure (`services/media/mediaEdgePurge.ts`). For checking the
 * `/media/*` Cache Rule end to end, and for an urgent removal that cannot wait.
 *
 * It names exactly the tags the proxy's responses carry, on every configured
 * zone (`CLOUDFLARE_MEDIA_PURGE_ZONES`, both API hosts by default), and calls
 * Cloudflare directly, in the call sizes the queue uses. It needs no database
 * and no queue: only the purge token.
 *
 * ENV
 *   MEDIA_EDGE_PURGE_URLS     comma-separated remote media URLs (the `url` the proxy is asked for)
 *   MEDIA_EDGE_PURGE_DOMAINS  comma-separated remote domains (each with its subdomains)
 *   DRY_RUN                   a plan unless exactly `0` or `false`: prints the tags and calls, sends nothing
 *   CONFIRM_ADMIN_MUTATION    must equal `purgeFederatedMediaEdge` for a live run
 *   CLOUDFLARE_PURGE_TOKEN    live run only (SSM `/oxy/mention/CLOUDFLARE_PURGE_TOKEN`); never printed
 *   EDGE_CACHE_PURGE_ENABLED  `true` for a live run outside production
 *
 *   MEDIA_EDGE_PURGE_URLS='https://files.example/a.jpg' \
 *     bun packages/backend/src/scripts/purgeFederatedMediaEdge.ts
 */
import { config } from '../config';
import {
  mediaEdgePurgeZoneIds,
  planMediaEdgePurge,
  runMediaEdgePurge,
} from '../services/media/mediaEdgePurge';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';

const SCRIPT_NAME = 'purgeFederatedMediaEdge';

function list(name: string): string[] {
  return (process.env[name] ?? '')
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
  const dryRun = isDryRun(process.env.DRY_RUN);
  const urls = list('MEDIA_EDGE_PURGE_URLS');
  const domains = list('MEDIA_EDGE_PURGE_DOMAINS');
  if (urls.length === 0 && domains.length === 0) {
    throw new Error('Name MEDIA_EDGE_PURGE_URLS or MEDIA_EDGE_PURGE_DOMAINS.');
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
      'The purge is off: set EDGE_CACHE_PURGE_ENABLED=true and CLOUDFLARE_PURGE_TOKEN.',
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
