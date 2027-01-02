/**
 * Mention's one way to reach Peable for tips.
 *
 * Mention sells inside its own app scope on the one Oxy merchant (Peable ADR 0027, docs/boost.md): it has no
 * merchant of its own, and a scope sees only what it opened. A creator is a connected account Mention opened,
 * named `mention:…` (`tipCreatorReference`) and naming their OWN Oxy account, whose Peable wallet receives, and a
 * tip is a `FAIR` Checkout Session on behalf of that account (`connected_account`) for Mention's own "Mention
 * tip" product. The coins go from the tipper's wallet to the creator's in one transaction; Mention, Oxy and
 * Peable never hold or convert them and take no fee, so no `application_fee_amount` and no transfer appear
 * anywhere here.
 *
 * Each call acts for the person it is about (`actingFor`, oxy ADR 0066): the creator for their own account,
 * the tipper for their own checkout. No permission is asked of anyone.
 */
import {
  type CheckoutSession,
  type ConnectedAccount,
  type Peable,
  peableForOxyService,
} from '@peable.to/sdk';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import type { TipNetwork } from '../../db/schema/tips';
import { toTipError } from './tipError';

export type TipPeableClient = Pick<
  Peable,
  'products' | 'connectedAccounts' | 'checkout' | 'dispose'
>;

/** The metadata that marks Mention's tip product among the products of its scope. */
export const TIP_PRODUCT_MARK = { mention_product: 'mention_tip' } as const;

/** A checkout lives an hour: Peable asks for at least 30 minutes, and a wallet payment needs far less. */
export const TIP_SESSION_LIFETIME_SECONDS = 60 * 60;

/** A connected account of the `mention` scope must be named under `mention:` (Peable ADR 0027 D2a). */
export const tipCreatorReference = (oxyUserId: string) => `mention:tip-creator:${oxyUserId}`;
export const tipSessionReference = (tipId: string) => `mention-tip:${tipId}`;

export interface TipGateway {
  /** The FairCoin network of Mention's scope: `testnet` in test mode, `mainnet` in live mode. */
  network(actingFor: string): Promise<TipNetwork>;
  /** The creator's connected account, opened on the first call and the same one after. */
  openAccount(creatorId: string, network: TipNetwork): Promise<ConnectedAccount>;
  /** Peable's own onboarding page, where the creator confirms their wallet. Minted per request, never stored. */
  accountLink(
    creatorId: string,
    accountId: string,
    urls: { returnUrl: string; refreshUrl: string },
  ): Promise<{ url: string; expiresAt: Date }>;
  retrieveAccount(creatorId: string, accountId: string): Promise<ConnectedAccount>;
  createSession(input: {
    tipId: string;
    tipperId: string;
    peableAccountId: string;
    amountFairBaseUnits: number;
  }): Promise<CheckoutSession>;
  retrieveSession(tipperId: string, sessionId: string): Promise<CheckoutSession>;
}

interface TipProduct {
  readonly id: string;
  readonly livemode: boolean;
}

async function findOrCreateTipProduct(client: TipPeableClient): Promise<TipProduct> {
  for await (const candidate of client.products.list({ active: true, limit: 100 })) {
    if (candidate.metadata.mention_product === TIP_PRODUCT_MARK.mention_product) return candidate;
  }
  // Repeated within a day (Peable keeps a key that long) answers the same product, so two pods starting together
  // make one; afterwards the list above finds it.
  return client.products.create(
    { name: 'Mention tip', metadata: { ...TIP_PRODUCT_MARK } },
    { idempotencyKey: 'mention-tip-product' },
  );
}

export function createPeableTipGateway(
  open: (accountId: string) => TipPeableClient = (accountId) =>
    peableForOxyService({ oxy: getServiceOxyClient(), actingFor: { accountId } }),
  clock: () => Date = () => new Date(),
): TipGateway {
  async function withClient<T>(accountId: string, use: (client: TipPeableClient) => Promise<T>) {
    let client: TipPeableClient | undefined;
    try {
      client = open(accountId);
      return await use(client);
    } catch (error) {
      throw toTipError(error);
    } finally {
      client?.dispose();
    }
  }

  // Mention's tip product is one row of its scope, the same for every caller: found once per process, made the
  // first time none exists. A failed lookup is not remembered.
  let product: Promise<TipProduct> | undefined;
  const tipProduct = (client: TipPeableClient) => {
    product ??= findOrCreateTipProduct(client).catch((error: unknown) => {
      product = undefined;
      throw error;
    });
    return product;
  };

  return {
    // The product is read through the scope, so it proves the scope and the environment: its mode is the
    // network's, and another environment's workload cannot open a mainnet account.
    network: (actingFor) =>
      withClient(actingFor, async (client) =>
        (await tipProduct(client)).livemode ? 'mainnet' : 'testnet',
      ),

    openAccount: (creatorId, network) =>
      withClient(creatorId, (client) =>
        client.connectedAccounts.create(
          {
            external_ref: tipCreatorReference(creatorId),
            // Nothing sent here decides where the money goes: the creator's own account receives, and only the
            // creator, signed in on Peable's page, can turn it on.
            faircoin: { network, oxy_user_id: creatorId },
          },
          { idempotencyKey: `mention-tip-account:${creatorId}:${network}` },
        ),
      ),

    accountLink: (creatorId, accountId, urls) =>
      withClient(creatorId, async (client) => {
        // Deliberately no idempotency key: a link works once, so a retry mints a new one.
        const link = await client.connectedAccounts.createAccountLink(accountId, {
          rail: 'faircoin',
          return_url: urls.returnUrl,
          refresh_url: urls.refreshUrl,
        });
        return { url: link.url, expiresAt: new Date(link.expires_at * 1_000) };
      }),

    retrieveAccount: (creatorId, accountId) =>
      withClient(creatorId, (client) => client.connectedAccounts.retrieve(accountId)),

    createSession: (input) =>
      withClient(input.tipperId, async (client) => {
        const tip = await tipProduct(client);
        return client.checkout.sessions.create(
          {
            mode: 'payment',
            // Paid in Peable's sheet inside the app, never on a redirect.
            ui_mode: 'embedded',
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: 'FAIR',
                  unit_amount: String(input.amountFairBaseUnits),
                  // A scope's line names a product of the scope; it cannot describe one inline.
                  product: tip.id,
                },
              },
            ],
            // FairCoin only, straight to the creator's own Peable wallet.
            payment_method_types: ['faircoin'],
            connected_account: input.peableAccountId,
            client_reference_id: tipSessionReference(input.tipId),
            expires_at: Math.floor(clock().getTime() / 1_000) + TIP_SESSION_LIFETIME_SECONDS,
            metadata: { mention_tip_id: input.tipId, oxy_product_id: 'mention_tip' },
            payment_intent_data: { metadata: { mention_tip_id: input.tipId } },
            expand: ['payment_intent'],
          },
          // The tip's own id: a retried create answers the same session for as long as Peable keeps the key.
          { idempotencyKey: tipSessionReference(input.tipId) },
        );
      }),

    retrieveSession: (tipperId, sessionId) =>
      withClient(tipperId, (client) =>
        client.checkout.sessions.retrieve(sessionId, { expand: ['payment_intent'] }),
      ),
  };
}

export const peableTipGateway: TipGateway = createPeableTipGateway();
