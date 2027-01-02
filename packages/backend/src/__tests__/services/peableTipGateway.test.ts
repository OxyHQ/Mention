import { PeableError } from '@peable.to/sdk';
import { describe, expect, it, vi } from 'vitest';
import { createPeableTipGateway, type TipPeableClient } from '../../services/tips/peableTipGateway';
import { TipError, toTipError } from '../../services/tips/tipError';

function fakeClient(overrides: Record<string, unknown> = {}) {
  const client = {
    products: {
      list: vi.fn(() =>
        (async function* () {
          yield { id: 'prod_boost', livemode: false, metadata: {} };
          yield { id: 'prod_tip', livemode: false, metadata: { mention_product: 'mention_tip' } };
        })(),
      ),
      create: vi.fn(async () => ({ id: 'prod_new', livemode: false, metadata: {} })),
    },
    connectedAccounts: {
      create: vi.fn(async () => ({ id: 'ca_1' })),
      createAccountLink: vi.fn(async () => ({
        url: 'https://peable.test/l',
        expires_at: 1_800_000_000,
      })),
      retrieve: vi.fn(async () => ({ id: 'ca_1' })),
    },
    checkout: {
      sessions: {
        create: vi.fn(async () => ({ id: 'cs_1' })),
        retrieve: vi.fn(async () => ({ id: 'cs_1' })),
      },
    },
    dispose: vi.fn(),
    ...overrides,
  };
  return client as typeof client & TipPeableClient;
}

function gatewayOver(client: TipPeableClient) {
  const opened: string[] = [];
  const gateway = createPeableTipGateway(
    (accountId) => {
      opened.push(accountId);
      return client;
    },
    () => new Date('2027-01-02T00:00:00Z'),
  );
  return { gateway, opened };
}

describe('the Peable tip gateway', () => {
  it('opens the creator’s FairCoin account naming their own Oxy account, and never sends a key', async () => {
    const client = fakeClient();
    const { gateway, opened } = gatewayOver(client);
    await gateway.openAccount('creator-1', 'testnet');
    expect(opened).toEqual(['creator-1']);
    expect(client.connectedAccounts.create).toHaveBeenCalledWith(
      {
        external_ref: 'mention:tip-creator:creator-1',
        faircoin: { network: 'testnet', oxy_user_id: 'creator-1' },
      },
      { idempotencyKey: 'mention-tip-account:creator-1:testnet' },
    );
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });

  it('mints a FairCoin account link with no idempotency key, so a retry gets a new link', async () => {
    const client = fakeClient();
    const { gateway } = gatewayOver(client);
    const link = await gateway.accountLink('creator-1', 'ca_1', {
      returnUrl: 'https://mention.test/settings/tips?peable=return',
      refreshUrl: 'https://mention.test/settings/tips?peable=refresh',
    });
    expect(client.connectedAccounts.createAccountLink).toHaveBeenCalledWith('ca_1', {
      rail: 'faircoin',
      return_url: 'https://mention.test/settings/tips?peable=return',
      refresh_url: 'https://mention.test/settings/tips?peable=refresh',
    });
    expect(link).toEqual({ url: 'https://peable.test/l', expiresAt: new Date(1_800_000_000_000) });
  });

  it('creates a FAIR, FairCoin-only session on behalf of the creator, with no fee and no transfer', async () => {
    const client = fakeClient();
    const { gateway, opened } = gatewayOver(client);
    await gateway.createSession({
      tipId: 'tip-1',
      tipperId: 'tipper-1',
      peableAccountId: 'ca_1',
      amountFairBaseUnits: 250_000_000,
    });
    expect(opened).toEqual(['tipper-1']);
    const [params, options] = client.checkout.sessions.create.mock.calls[0] as unknown as [
      Record<string, unknown>,
      Record<string, unknown>,
    ];
    expect(params).toEqual({
      mode: 'payment',
      ui_mode: 'embedded',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'FAIR',
            unit_amount: '250000000',
            product: 'prod_tip',
          },
        },
      ],
      payment_method_types: ['faircoin'],
      connected_account: 'ca_1',
      client_reference_id: 'mention-tip:tip-1',
      expires_at: Math.floor(Date.parse('2027-01-02T01:00:00Z') / 1000),
      metadata: { mention_tip_id: 'tip-1', oxy_product_id: 'mention_tip' },
      payment_intent_data: { metadata: { mention_tip_id: 'tip-1' } },
      expand: ['payment_intent'],
    });
    expect(options).toEqual({ idempotencyKey: 'mention-tip:tip-1' });
    // Nothing that would move, hold or skim the coins.
    for (const forbidden of [
      'application_fee_amount',
      'transfer_data',
      'on_behalf_of',
      'customer',
    ]) {
      expect(params).not.toHaveProperty(forbidden);
    }
  });

  it('follows its scope’s mode for the network, read from the tip product', async () => {
    const live = fakeClient({
      products: {
        list: vi.fn(() =>
          (async function* () {
            yield {
              id: 'prod_tip',
              livemode: true,
              metadata: { mention_product: 'mention_tip' },
            };
          })(),
        ),
        create: vi.fn(),
      },
    });
    expect(await gatewayOver(live).gateway.network('c')).toBe('mainnet');
    expect(await gatewayOver(fakeClient()).gateway.network('c')).toBe('testnet');
  });

  it('makes the tip product once when the scope has none, and finds it after', async () => {
    const none = fakeClient({
      products: {
        list: vi.fn(() => (async function* () {})()),
        create: vi.fn(async () => ({ id: 'prod_made', livemode: false, metadata: {} })),
      },
    });
    const { gateway } = gatewayOver(none);
    await gateway.createSession({
      tipId: 'tip-1',
      tipperId: 't',
      peableAccountId: 'ca_1',
      amountFairBaseUnits: 100_000_000,
    });
    await gateway.network('c');
    expect(none.products.create).toHaveBeenCalledTimes(1);
    expect(none.products.create).toHaveBeenCalledWith(
      { name: 'Mention tip', metadata: { mention_product: 'mention_tip' } },
      { idempotencyKey: 'mention-tip-product' },
    );
    const [params] = none.checkout.sessions.create.mock.calls[0] as unknown as [
      { line_items: { price_data: { product: string } }[] },
    ];
    expect(params.line_items[0].price_data.product).toBe('prod_made');
  });

  it('does not remember a failed product lookup', async () => {
    let fail = true;
    const client = fakeClient({
      products: {
        list: vi.fn(() => {
          if (fail) throw new PeableError('api_error', 'down', { statusCode: 503 });
          return (async function* () {
            yield { id: 'prod_tip', livemode: false, metadata: { mention_product: 'mention_tip' } };
          })();
        }),
        create: vi.fn(),
      },
    });
    const { gateway } = gatewayOver(client);
    await expect(gateway.network('c')).rejects.toMatchObject({ code: 'tips-unavailable' });
    fail = false;
    expect(await gateway.network('c')).toBe('testnet');
  });

  it('releases its client when the call fails, and answers in the tips vocabulary', async () => {
    const client = fakeClient({
      connectedAccounts: {
        ...fakeClient().connectedAccounts,
        retrieve: vi.fn(async () => {
          throw new PeableError('invalid_request_error', 'secret cs_live_x in a message', {
            statusCode: 409,
            code: 'faircoin_wallet_missing',
          });
        }),
      },
    });
    const { gateway } = gatewayOver(client);
    const failure = await gateway.retrieveAccount('c', 'ca_1').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TipError);
    expect(failure).toMatchObject({ status: 409, code: 'wallet-missing' });
    expect(String((failure as Error).message)).not.toContain('secret');
    expect(client.dispose).toHaveBeenCalledTimes(1);
  });
});

describe('toTipError', () => {
  it('keeps the refusals a person can act on and hides everything else', () => {
    const peable = (code: string) =>
      new PeableError('invalid_request_error', 'details', { statusCode: 400, code });
    expect(toTipError(peable('faircoin_amount_too_small'))).toMatchObject({
      status: 422,
      code: 'amount-too-small',
    });
    expect(toTipError(peable('account_not_ready'))).toMatchObject({
      status: 503,
      code: 'tips-unavailable',
    });
    expect(toTipError(new Error('boom'))).toMatchObject({ status: 503, code: 'tips-unavailable' });
    const own = new TipError(409, 'already-linked');
    expect(toTipError(own)).toBe(own);
  });
});
