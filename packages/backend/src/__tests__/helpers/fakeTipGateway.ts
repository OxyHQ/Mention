import type { CheckoutSession, ConnectedAccount } from '@peable.to/sdk';
import { vi } from 'vitest';
import type { TipGateway } from '../../services/tips/peableTipGateway';
import { TipError } from '../../services/tips/tipError';

/** Peable's records, as much as the tip service reads, and what a test wants them to say next. */
export interface FakePeable {
  gateway: TipGateway;
  accounts: Map<string, ConnectedAccount>;
  sessions: Map<string, CheckoutSession>;
  /** Every `createSession` input, in order. */
  created: Array<Parameters<TipGateway['createSession']>[0]>;
  /** The creator confirms their wallet on Peable's page. */
  confirm(accountId: string): void;
  /** The tipper's wallet paid and the payment confirmed. */
  pay(sessionId: string): void;
  /** The session ran out unpaid. */
  expire(sessionId: string): void;
  /** The payment was cancelled (underpaid) after the broadcast. */
  underpay(sessionId: string): void;
}

export function createFakePeable(livemode = false): FakePeable {
  const accounts = new Map<string, ConnectedAccount>();
  const sessions = new Map<string, CheckoutSession>();
  const created: FakePeable['created'] = [];
  let sequence = 0;

  const account = (creatorId: string, network: 'testnet' | 'mainnet'): ConnectedAccount =>
    ({
      id: `ca_${creatorId.replace(/\W/g, '')}`,
      object: 'connected_account',
      livemode,
      external_ref: `mention:tip-creator:${creatorId}`,
      rails: ['faircoin'],
      faircoin: { network, status: 'pending', oxy_user_id: creatorId, registered_at: null },
    }) as unknown as ConnectedAccount;

  const session = (input: Parameters<TipGateway['createSession']>[0]): CheckoutSession => {
    sequence += 1;
    const id = `cs_test${sequence}`;
    return {
      id,
      object: 'checkout_session',
      livemode,
      mode: 'payment',
      ui_mode: 'embedded',
      status: 'open',
      payment_status: 'unpaid',
      currency: 'FAIR',
      amount_total: String(input.amountFairBaseUnits),
      client_reference_id: `mention-tip:${input.tipId}`,
      connected_account: input.peableAccountId,
      payment_method_types: ['faircoin'],
      client_secret: `${id}_secret_abc`,
      expires_at: Math.floor(Date.now() / 1000) + 3_600,
      payment_intent: {
        id: `pi_test${sequence}`,
        rail: 'faircoin',
        status: 'requires_action',
        amount: String(input.amountFairBaseUnits),
        connected_account: input.peableAccountId,
        application_fee_amount: null,
      },
    } as unknown as CheckoutSession;
  };

  const sessionOf = (id: string) => {
    const found = sessions.get(id);
    if (!found) throw new Error(`no fake session ${id}`);
    return found as unknown as Record<string, unknown> & {
      payment_intent: Record<string, unknown>;
    };
  };

  const gateway: TipGateway = {
    network: vi.fn(async () => (livemode ? ('mainnet' as const) : ('testnet' as const))),
    openAccount: vi.fn(async (creatorId, network) => {
      const existing = [...accounts.values()].find((a) => a.faircoin?.oxy_user_id === creatorId);
      if (existing) return existing;
      const opened = account(creatorId, network);
      accounts.set(opened.id, opened);
      return opened;
    }),
    accountLink: vi.fn(async (_creatorId, accountId) => ({
      url: `https://peable.test/connect/${accountId}`,
      expiresAt: new Date(Date.now() + 3_600_000),
    })),
    retrieveAccount: vi.fn(async (_creatorId, accountId) => {
      const found = accounts.get(accountId);
      if (!found) throw new TipError(503, 'tips-unavailable');
      return found;
    }),
    createSession: vi.fn(async (input) => {
      created.push(input);
      const opened = session(input);
      sessions.set(opened.id, opened);
      return opened;
    }),
    retrieveSession: vi.fn(async (_tipperId, sessionId) => {
      const found = sessions.get(sessionId);
      if (!found) throw new TipError(503, 'tips-unavailable');
      return found;
    }),
  };

  return {
    gateway,
    accounts,
    sessions,
    created,
    confirm(accountId) {
      const found = accounts.get(accountId);
      if (!found?.faircoin) throw new Error(`no fake account ${accountId}`);
      found.faircoin = { ...found.faircoin, status: 'active', registered_at: 1_798_000_000 };
    },
    pay(sessionId) {
      const found = sessionOf(sessionId);
      found.status = 'complete';
      found.payment_status = 'paid';
      found.client_secret = null;
      found.payment_intent.status = 'succeeded';
    },
    expire(sessionId) {
      const found = sessionOf(sessionId);
      found.status = 'expired';
      found.client_secret = null;
    },
    underpay(sessionId) {
      const found = sessionOf(sessionId);
      found.status = 'complete';
      found.payment_status = 'unpaid';
      found.payment_intent.status = 'canceled';
    },
  };
}
