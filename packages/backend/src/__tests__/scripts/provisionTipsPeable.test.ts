import { describe, expect, it } from 'bun:test';
import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto';
import { MENTION_SERVICE_APPLICATION_ID } from '@oxy.so/mention-contracts';
import { PeableError } from '@peable.to/sdk';
import {
  provisionTipsPeable,
  type ProvisioningClient,
  sealSecret,
} from '../../scripts/provisionTipsPeable';
import { TIPS_WEBHOOK_EVENTS } from '../../services/tips/tipWebhookEvents';

const URL_ = 'https://api.mention.org/webhooks/peable/tips';
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const recipientKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
/** Key-shaped, built at run time (no secret-shaped literal in the repository). */
const signing = () => `whsec_${'ab'.repeat(16)}`;
const open = (sealed: string) =>
  privateDecrypt(
    { key: keys.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(sealed, 'base64'),
  ).toString('utf8');

interface Endpoint {
  id: string;
  url: string;
  enabled_events: string[];
}

function fakePeable(
  state: { merchant?: { id: string; oxy_app_id: string }; endpoints?: Endpoint[] } = {},
) {
  const calls: string[] = [];
  const store = { merchant: state.merchant, endpoints: [...(state.endpoints ?? [])] };
  const client = {
    merchants: {
      retrieve: async () => {
        calls.push('merchants.retrieve');
        if (!store.merchant) {
          throw new PeableError('invalid_request_error', 'none', {
            statusCode: 404,
            code: 'merchant_missing',
          });
        }
        return store.merchant;
      },
      register: async () => {
        calls.push('merchants.register');
        store.merchant = { id: 'merch_1', oxy_app_id: MENTION_SERVICE_APPLICATION_ID };
        return store.merchant;
      },
    },
    webhookEndpoints: {
      list: () => {
        calls.push('webhookEndpoints.list');
        return (async function* () {
          for (const endpoint of store.endpoints) yield endpoint;
        })();
      },
      create: async (params: { url: string; enabled_events: string[] }) => {
        calls.push('webhookEndpoints.create');
        const endpoint = { id: 'we_1', url: params.url, enabled_events: params.enabled_events };
        store.endpoints.push(endpoint);
        return { ...endpoint, secret: signing() };
      },
      update: async (id: string, params: { enabled_events: string[] }) => {
        calls.push('webhookEndpoints.update');
        const endpoint = store.endpoints.find((candidate) => candidate.id === id) as Endpoint;
        endpoint.enabled_events = params.enabled_events;
        return endpoint;
      },
      rollSecret: async () => {
        calls.push('webhookEndpoints.rollSecret');
        return { secret: signing() };
      },
    },
  } as unknown as ProvisioningClient;
  return { client, calls, store };
}

const run = (
  client: ProvisioningClient,
  overrides: Partial<Parameters<typeof provisionTipsPeable>[1]> = {},
) =>
  provisionTipsPeable(client, {
    dryRun: false,
    webhookUrl: URL_,
    recipientKey,
    rollSecret: false,
    ...overrides,
  });

describe('provisionTipsPeable', () => {
  it('previews without changing anything at Peable', async () => {
    const { client, calls } = fakePeable();
    const report = await run(client, { dryRun: true });
    expect(report.merchant.state).toBe('missing');
    expect(calls).toEqual(['merchants.retrieve']);
  });

  it('previews the endpoint it would create once the merchant exists', async () => {
    const { client, calls } = fakePeable({
      merchant: { id: 'merch_1', oxy_app_id: MENTION_SERVICE_APPLICATION_ID },
    });
    const report = await run(client, { dryRun: true });
    expect(report.endpoint.state).toBe('would_create');
    expect(calls.some((call) => call.endsWith('create') || call.endsWith('register'))).toBe(false);
  });

  it('registers the merchant and creates the endpoint, sealing the secret to the operator only', async () => {
    const { client, calls, store } = fakePeable();
    const report = await run(client);
    expect(report.merchant).toEqual({ id: 'merch_1', state: 'registered' });
    expect(report.endpoint).toMatchObject({ id: 'we_1', state: 'created' });
    expect(store.endpoints[0].enabled_events).toEqual([...TIPS_WEBHOOK_EVENTS]);
    expect(store.endpoints[0].url).toBe(URL_);
    expect(calls).toContain('merchants.register');

    expect(open(report.sealedSecret as string)).toBe(signing());
    // The plaintext is nowhere in what would be logged.
    const { sealedSecret: _sealed, ...logged } = report;
    expect(JSON.stringify(logged)).not.toContain(signing());
    expect(JSON.stringify(report)).not.toContain(signing());
  });

  it('is idempotent: a second run changes nothing and seals nothing', async () => {
    const { client, calls } = fakePeable();
    await run(client);
    calls.length = 0;
    const again = await run(client);
    expect(again.merchant.state).toBe('exists');
    expect(again.endpoint.state).toBe('exists');
    expect(again.sealedSecret).toBeUndefined();
    expect(calls.filter((call) => /create|register|update|roll/.test(call))).toEqual([]);
  });

  it('adds a missing event to an existing endpoint and keeps its secret', async () => {
    const { client, store } = fakePeable({
      merchant: { id: 'merch_1', oxy_app_id: MENTION_SERVICE_APPLICATION_ID },
      endpoints: [{ id: 'we_9', url: URL_, enabled_events: ['checkout.session.completed'] }],
    });
    const report = await run(client);
    expect(report.endpoint.state).toBe('updated');
    expect(report.sealedSecret).toBeUndefined();
    for (const event of TIPS_WEBHOOK_EVENTS)
      expect(store.endpoints[0].enabled_events).toContain(event);
  });

  it('mints and seals a new secret only when asked to roll', async () => {
    const { client } = fakePeable({
      merchant: { id: 'merch_1', oxy_app_id: MENTION_SERVICE_APPLICATION_ID },
      endpoints: [{ id: 'we_9', url: URL_, enabled_events: [...TIPS_WEBHOOK_EVENTS] }],
    });
    const report = await run(client, { rollSecret: true });
    expect(report.endpoint.state).toBe('rolled');
    expect(open(report.sealedSecret as string)).toBe(signing());
  });

  it('refuses to create an endpoint whose secret no one could receive', async () => {
    const { client, calls } = fakePeable({
      merchant: { id: 'merch_1', oxy_app_id: MENTION_SERVICE_APPLICATION_ID },
    });
    await expect(run(client, { recipientKey: undefined })).rejects.toThrow('--recipient-key');
    await expect(run(client, { recipientKey: 'not-a-key' })).rejects.toThrow();
    expect(calls).not.toContain('webhookEndpoints.create');
  });

  it('refuses a merchant that is not Mention’s own', async () => {
    const { client, calls } = fakePeable({
      merchant: { id: 'merch_x', oxy_app_id: 'another-app' },
    });
    await expect(run(client)).rejects.toThrow('not Mention');
    expect(calls).not.toContain('webhookEndpoints.create');
  });

  it('only accepts an RSA public key to seal to', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const der = ec.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    expect(() => sealSecret('x', der)).toThrow('RSA');
  });
});
