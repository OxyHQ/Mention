/**
 * One-shot: give Mention what it needs at Peable to take creator FairCoin tips (docs/tips.md): its own merchant,
 * and the webhook endpoint `POST /webhooks/peable/tips` is signed for.
 *
 * WHY A JOB. Peable mints a webhook's signing secret and shows it exactly once, and Mention's task role calls no
 * AWS API, so nothing running in a task may write it to SSM. A person at Orbit would have to copy it by hand. This
 * does the same calls with Mention's own workload identity (no key, no permission asked of anyone) and SEALS the
 * secret to a public key the operator holds, so the only thing that ever reaches a log is ciphertext:
 *
 *   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:3072 -out key.pem     # kept on the operator's machine
 *   openssl pkey -in key.pem -pubout -outform DER | base64 -w0                    # the --recipient-key
 *
 * The operator opens the printed `SEALED_TIPS_WEBHOOK_SECRET=` line with the private key and writes the result
 * straight to SSM `/oxy/mention/TIPS_PEABLE_WEBHOOK_SECRET` (`aws ssm put-parameter --type SecureString`), never
 * to a terminal, a file in the repository or a chat.
 *
 * WHAT IT DOES, each step idempotent:
 *  1. Mention's merchant for this workload's environment: read; registered when Peable answers `merchant_missing`.
 *  2. The webhook endpoint for `<api origin>/webhooks/peable/tips`: created with `TIPS_WEBHOOK_EVENTS` (only when a
 *     `--recipient-key` is given, since a secret nobody can receive must not be minted); an existing one has any
 *     missing event added and keeps its secret. `--roll-secret` mints a new secret for an existing endpoint (Peable
 *     keeps the previous one valid for a short overlap) and seals it the same way, for a secret that was lost.
 *
 * SAFETY:
 *  1. `--dry-run` defaults to `true`: it reads and reports, and changes nothing at Peable.
 *  2. `assertAdminMutationAllowed` refuses a mutating run until the operator names the script back.
 *  3. It refuses a merchant that is not Mention's own, and never prints, logs or returns a plaintext secret.
 *
 *   bun packages/backend/dist/src/scripts/provisionTipsPeable.js
 *   bun packages/backend/dist/src/scripts/provisionTipsPeable.js --dry-run=false \
 *     --confirm=provisionTipsPeable --recipient-key=<base64 SPKI DER>
 */

import { constants, createPublicKey, publicEncrypt } from 'node:crypto';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';
import { PeableError, type Peable, peableForOxyService } from '@peable.to/sdk';
import { config } from '../config';
import { TIPS_WEBHOOK_EVENTS, TIPS_WEBHOOK_PATH } from '../services/tips/tipWebhookEvents';
import { logger } from '../utils/logger';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs, scriptArg } from './lib/scriptArgs';

export const SCRIPT_NAME = 'provisionTipsPeable';
const ARGS = ['dry-run', 'recipient-key', 'roll-secret'] as const;

export type ProvisioningClient = Pick<Peable, 'merchants' | 'webhookEndpoints'>;

export interface ProvisionOptions {
  dryRun: boolean;
  webhookUrl: string;
  /** The operator's RSA public key, base64 SPKI DER. The only way a secret leaves this job. */
  recipientKey?: string | undefined;
  rollSecret: boolean;
}

export interface ProvisionReport {
  merchant: { id: string | null; state: 'exists' | 'registered' | 'missing' };
  endpoint: {
    id: string | null;
    state: 'exists' | 'created' | 'updated' | 'rolled' | 'would_create' | 'unavailable';
    events: string[];
  };
  /** RSA-OAEP(SHA-256) of the signing secret, base64. Present only when a secret was minted this run. */
  sealedSecret?: string;
}

/** Seals `secret` to the operator's public key. Throws on a key that is not an RSA public key. */
export function sealSecret(secret: string, recipientKey: string): string {
  const key = createPublicKey({
    key: Buffer.from(recipientKey, 'base64'),
    format: 'der',
    type: 'spki',
  });
  if (key.asymmetricKeyType !== 'rsa') throw new Error('--recipient-key must be an RSA public key');
  return publicEncrypt(
    { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(secret, 'utf8'),
  ).toString('base64');
}

function isMerchantMissing(error: unknown): boolean {
  return error instanceof PeableError && error.code === 'merchant_missing';
}

export async function provisionTipsPeable(
  client: ProvisioningClient,
  options: ProvisionOptions,
): Promise<ProvisionReport> {
  let merchant: { id: string; oxy_app_id: string } | null = null;
  try {
    merchant = await client.merchants.retrieve();
  } catch (error) {
    if (!isMerchantMissing(error)) throw error;
  }
  let merchantState: ProvisionReport['merchant']['state'] = merchant ? 'exists' : 'missing';
  if (!merchant && !options.dryRun) {
    merchant = await client.merchants.register(
      { display_name: 'Mention' },
      { idempotencyKey: 'mention-merchant' },
    );
    merchantState = 'registered';
  }
  if (merchant && merchant.oxy_app_id !== MENTION_SERVICE_APPLICATION_ID) {
    throw new Error(
      'Peable answered a merchant that is not Mention’s own; refusing to provision it',
    );
  }
  if (!merchant) {
    return {
      merchant: { id: null, state: 'missing' },
      endpoint: { id: null, state: 'unavailable', events: [] },
    };
  }

  let existing: { id: string; enabled_events: readonly string[] } | undefined;
  for await (const endpoint of client.webhookEndpoints.list({ limit: 100 })) {
    if (endpoint.url === options.webhookUrl) existing = endpoint;
  }
  const wanted: readonly string[] = TIPS_WEBHOOK_EVENTS;

  if (!existing) {
    if (options.dryRun) {
      return {
        merchant: { id: merchant.id, state: merchantState },
        endpoint: { id: null, state: 'would_create', events: [...wanted] },
      };
    }
    // A secret is shown once: never mint one that no one can receive.
    if (!options.recipientKey) {
      throw new Error(
        '--recipient-key is required to create the endpoint: its secret is shown once',
      );
    }
    sealSecret('probe', options.recipientKey);
    const created = await client.webhookEndpoints.create(
      {
        url: options.webhookUrl,
        enabled_events: [...TIPS_WEBHOOK_EVENTS],
        description: 'Mention creator tips',
      },
      { idempotencyKey: `mention-tips-webhook:${options.webhookUrl}` },
    );
    return {
      merchant: { id: merchant.id, state: merchantState },
      endpoint: { id: created.id, state: 'created', events: [...created.enabled_events] },
      sealedSecret: sealSecret(created.secret, options.recipientKey),
    };
  }

  const missing = wanted.filter((event) => !existing.enabled_events.includes(event));
  let state: ProvisionReport['endpoint']['state'] = 'exists';
  let events = [...existing.enabled_events];
  let sealedSecret: string | undefined;
  if (!options.dryRun && missing.length > 0) {
    const updated = await client.webhookEndpoints.update(existing.id, {
      enabled_events: [...existing.enabled_events, ...missing] as never,
    });
    events = [...updated.enabled_events];
    state = 'updated';
  }
  if (!options.dryRun && options.rollSecret) {
    if (!options.recipientKey) throw new Error('--recipient-key is required to roll the secret');
    const rolled = await client.webhookEndpoints.rollSecret(existing.id);
    sealedSecret = sealSecret(rolled.secret, options.recipientKey);
    state = 'rolled';
  }
  return {
    merchant: { id: merchant.id, state: merchantState },
    endpoint: { id: existing.id, state, events },
    ...(sealedSecret ? { sealedSecret } : {}),
  };
}

async function main(): Promise<number> {
  const args = parseScriptArgs(ARGS);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  const client = peableForOxyService({ oxy: getServiceOxyClient() });
  try {
    const { sealedSecret, ...report } = await provisionTipsPeable(client, {
      dryRun,
      webhookUrl: `${config.publicApiUrl.replace(/\/$/, '')}${TIPS_WEBHOOK_PATH}`,
      recipientKey: scriptArg('recipient-key'),
      rollSecret: booleanArg('roll-secret', args['roll-secret'], false),
    });
    logger.info(`[${SCRIPT_NAME}] done`, { dryRun, ...report });
    // Ciphertext only: it opens with the operator's private key and nothing else.
    if (sealedSecret) process.stdout.write(`SEALED_TIPS_WEBHOOK_SECRET=${sealedSecret}\n`);
    return 0;
  } finally {
    client.dispose();
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      process.exit(1);
    },
  );
}
