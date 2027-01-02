/**
 * Creator tips in FairCoin (docs/tips.md): a tip from one person to another.
 *
 * ## Non-custodial
 *
 * The tipper's wallet pays the Peable wallet of the creator's own Oxy account, in one transaction. Mention
 * records the tip so both people see it settled; it holds no balance, converts nothing, takes no fee and
 * creates no wallet: the creator's wallet is their own Oxy identity key, and Peable resolves it from their Oxy
 * user id (docs/tips.md). A creator links nothing.
 *
 * ## Peable decides, and is always re-read
 *
 * A tip is settled only when Peable's own read of its Checkout Session and payment say it was paid. A webhook
 * body, a return URL or a client's word decides nothing: each of them only says WHEN to read Peable again. That
 * is what makes a replayed, forged-late or out-of-order delivery harmless, and it is why the same
 * {@link TipService.reconcileTip} serves the webhook, the tipper's status read and the creator's settings.
 */
import { eq } from 'drizzle-orm';
import {
  isTipAmount,
  type ReceivedTip,
  type RegisterTipWalletRequest,
  type StartTipRequest,
  type TipCheckout,
  type TipPerson,
  type TipSettings,
  type TipSummary,
} from '@mention/shared-types/tips';
import type { CheckoutSession, ConnectedAccount } from '@peable.to/sdk';
import {
  acceptsTips,
  attachTipAccount,
  attachTipSession,
  closeTip,
  findTip,
  findTipByPeableSession,
  insertTip,
  pendingTipsFor,
  receivedTipsFor,
  setAcceptsTips,
  type TipRow,
} from '../../db/tips/tipRepository';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { createRemoteAccountClassifier } from '../federation/remoteAccountClassifier';
import { writeTipNotification } from '../../utils/notificationUtils';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { logger } from '../../utils/logger';
import { invalidateTipEligibility } from './tipEligibility';
import { peableTipGateway, type TipGateway } from './peableTipGateway';
import { TipError, tipsUnavailable } from './tipError';
import { forgetTipWallet, walletOf, type WalletAnswer } from './tipWallet';

/** How many received tips the creator's settings list. */
export const RECENT_TIPS_LIMIT = 20;
/** How many waiting tips a creator's refresh settles. */
const REFRESH_PENDING_LIMIT = 20;

export interface TipServiceDeps {
  gateway: TipGateway;
  /** Whether an account is a native one: a federated account has no Oxy wallet to tip. */
  isRemote: (oxyUserId: string) => Promise<boolean>;
  /** What the hint that decides who is shown the Tip action says about an account's wallet. */
  wallet: (
    oxyUserId: string,
    read?: undefined,
    options?: { fresh?: boolean },
  ) => Promise<WalletAnswer>;
  /** Tells the creator a tip arrived. Must be idempotent per tip and throw when it could not persist. */
  notifyCreator: (tip: TipRow) => Promise<void>;
  /** The author of a post, for a tip sent from it. */
  postAuthorOf: (postId: string) => Promise<string | null | undefined>;
  people: (ids: string[]) => Promise<Map<string, TipPerson>>;
  now: () => Date;
}

const toIso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export function tipSummary(tip: TipRow): TipSummary {
  return {
    id: tip.id,
    status: tip.status,
    amountFairBaseUnits: tip.amountFairBaseUnits,
    creatorId: tip.creatorOxyUserId,
    postId: tip.postId,
    settledAt: toIso(tip.settledAt),
  };
}

const referenceOf = (value: string | { id: string } | null | undefined) =>
  typeof value === 'string' ? value : (value?.id ?? null);

/** What Peable's records say became of a tip. */
type Outcome =
  | { kind: 'pending' }
  | { kind: 'settled'; paymentIntentId: string }
  | { kind: 'failed'; paymentIntentId: string | null }
  | { kind: 'expired' };

export function createTipService(deps: TipServiceDeps) {
  const { gateway } = deps;

  /**
   * The creator's Peable account, opened by the first tip and the same one after. Peable's own answer must be this
   * creator's, on this network, and ready: a first-party app's people need no confirmation, so anything else is
   * not the account this tip may name.
   */
  async function ensureAccount(
    tipperId: string,
    creatorId: string,
    network: TipRow['network'],
  ): Promise<ConnectedAccount> {
    const account = await gateway.openAccount(tipperId, creatorId, network);
    if (
      account.faircoin?.oxy_user_id !== creatorId ||
      account.faircoin.network !== network ||
      account.faircoin.status !== 'active'
    ) {
      logger.warn('[Tips] Peable opened an account that is not this creator’s');
      throw tipsUnavailable();
    }
    return account;
  }

  /**
   * Checks a session is exactly the order this tip opened: the creator's account, in FAIR, for the amount,
   * FairCoin only, on the network the tip was made for. Anything else is refused, never settled.
   */
  function assertSession(tip: TipRow, accountId: string, session: CheckoutSession) {
    const sessionAmount = String(tip.amountFairBaseUnits);
    if (
      session.id !== tip.peableSessionId ||
      session.client_reference_id !== `mention-tip:${tip.id}` ||
      session.mode !== 'payment' ||
      session.currency !== 'FAIR' ||
      session.amount_total !== sessionAmount ||
      referenceOf(session.connected_account) !== accountId ||
      session.livemode !== (tip.network === 'mainnet') ||
      session.payment_method_types.length !== 1 ||
      session.payment_method_types[0] !== 'faircoin'
    ) {
      logger.warn('[Tips] Peable answered a session that is not this tip’s', { tipId: tip.id });
      throw tipsUnavailable();
    }
  }

  function outcomeOf(tip: TipRow, accountId: string, session: CheckoutSession): Outcome {
    const payment =
      session.payment_intent && typeof session.payment_intent === 'object'
        ? session.payment_intent
        : null;
    if (session.status === 'expired') return { kind: 'expired' };
    if (session.status === 'complete' && session.payment_status === 'paid') {
      if (
        !payment ||
        payment.status !== 'succeeded' ||
        payment.rail !== 'faircoin' ||
        payment.amount !== String(tip.amountFairBaseUnits) ||
        referenceOf(payment.connected_account) !== accountId ||
        payment.application_fee_amount != null
      ) {
        // Paid by the session's word but not by the payment's: leave it for the next read, never settle on it.
        logger.warn('[Tips] A paid session has no matching succeeded payment', { tipId: tip.id });
        throw tipsUnavailable();
      }
      return { kind: 'settled', paymentIntentId: payment.id };
    }
    // Broadcast but unconfirmed stays pending; an underpayment cancels the payment and fails the tip.
    if (session.status === 'complete' && payment?.status === 'canceled') {
      return { kind: 'failed', paymentIntentId: payment.id };
    }
    return { kind: 'pending' };
  }

  /**
   * Reads the tip's session from Peable and closes the tip if Peable says it is over. Idempotent: only the
   * first reader of an outcome moves the row; a tip found already settled still gets its notification (it is
   * written once per tip), so a crash between the two never loses it.
   */
  async function reconcileWithSession(
    tip: TipRow,
  ): Promise<{ tip: TipRow; session: CheckoutSession | null }> {
    if (tip.status === 'settled') {
      await deps.notifyCreator(tip);
      return { tip, session: null };
    }
    if (tip.status !== 'pending' || !tip.peableSessionId) return { tip, session: null };
    // A tip opened before the account was kept on it names it by the creator: the same idempotent account.
    const accountId =
      tip.peableAccountId ??
      (await gateway.openAccount(tip.tipperOxyUserId, tip.creatorOxyUserId, tip.network)).id;
    const session = await gateway.retrieveSession(tip.tipperOxyUserId, tip.peableSessionId);
    assertSession(tip, accountId, session);
    const outcome = outcomeOf(tip, accountId, session);
    if (outcome.kind === 'pending') return { tip, session };
    const closed = await closeTip(
      tip.id,
      outcome.kind,
      deps.now(),
      outcome.kind === 'expired' ? null : outcome.paymentIntentId,
    );
    // Someone else closed it first; their side effects are theirs.
    if (!closed) return { tip: (await findTip(tip.id)) ?? tip, session };
    if (closed.status === 'settled') await deps.notifyCreator(closed);
    return { tip: closed, session };
  }

  async function reconcileTip(tip: TipRow): Promise<TipRow> {
    return (await reconcileWithSession(tip)).tip;
  }

  async function reconcileQuietly(tip: TipRow): Promise<TipRow> {
    try {
      return await reconcileTip(tip);
    } catch (error) {
      logger.warn('[Tips] A tip could not be reconciled yet', {
        tipId: tip.id,
        reason: error instanceof TipError ? error.code : 'unknown',
      });
      return tip;
    }
  }

  /**
   * The viewer's own tip setting, whether their wallet exists yet, and what they have received. Tips still waiting
   * on Peable are read first, so a creator who opens this sees what arrived even when a delivery was late.
   */
  async function readSettings(creatorId: string): Promise<TipSettings> {
    for (const tip of await pendingTipsFor(creatorId, REFRESH_PENDING_LIMIT)) {
      await reconcileQuietly(tip);
    }
    const [accept, wallet, received] = await Promise.all([
      acceptsTips(creatorId),
      // Fresh: the creator's own device may have just made their wallet, and is waiting to see it.
      deps.wallet(creatorId, undefined, { fresh: true }),
      receivedTipsFor(creatorId, RECENT_TIPS_LIMIT),
    ]);
    // Their own registered public key, so their devices can tell whether they hold it. Public half only. Read
    // whatever the wallet's source is now: an account that registered a wallet and later linked an identity key
    // still has it, and its device must be able to recognise it. A failed read is `known: false`, never `null`.
    let registered: string | null = null;
    let registeredKnown = wallet.state !== 'unknown';
    if (wallet.state === 'ready') {
      try {
        registered = await gateway.registeredWalletKey(creatorId);
      } catch {
        registeredKnown = false;
      }
    }
    const people = await deps.people([
      ...new Set(received.recent.map((tip) => tip.tipperOxyUserId)),
    ]);
    const recent: ReceivedTip[] = received.recent.flatMap((tip) =>
      tip.settledAt
        ? [
            {
              id: tip.id,
              amountFairBaseUnits: tip.amountFairBaseUnits,
              postId: tip.postId,
              settledAt: tip.settledAt.toISOString(),
              tipper: people.get(tip.tipperOxyUserId) ?? null,
            },
          ]
        : [],
    );
    return {
      acceptTips: accept,
      wallet: wallet.state,
      walletSource: wallet.source,
      registeredWalletKey: registered,
      registeredWalletKeyKnown: registeredKnown,
      received: { count: received.count, fairBaseUnits: received.fairBaseUnits, recent },
    };
  }

  return {
    reconcileTip,
    readSettings,

    /**
     * Registers the PUBLIC key of a wallet the viewer's own device generated, for the viewer's own account. Mention
     * holds no secret here: a public key and the signature that proves the device holds its private half. Peable is
     * write-once: another registered key answers `wallet-exists`, which the device resolves by adopting it.
     */
    async registerWallet(viewerId: string, key: RegisterTipWalletRequest): Promise<string> {
      try {
        const registered = await gateway.registerWalletKey(viewerId, key);
        return registered;
      } finally {
        forgetTipWallet(viewerId);
      }
    },

    /** The public key registered for the viewer (for a device that lost the race to read the winner's). */
    registeredWallet(viewerId: string): Promise<string | null> {
      return gateway.registeredWalletKey(viewerId);
    },

    /** The creator's own switch, on until they turn it off. It never needs a wallet. */
    async setAcceptTips(creatorId: string, accept: boolean): Promise<TipSettings> {
      await setAcceptsTips(creatorId, accept);
      invalidateTipEligibility(creatorId);
      return readSettings(creatorId);
    },

    /**
     * Opens (or resumes) a tip and the Peable checkout to pay it in. The tip row comes first, keyed by the
     * tipper's own idempotency key, so a retried request finds the same tip and the same session.
     */
    async startTip(tipperId: string, request: StartTipRequest): Promise<TipCheckout> {
      if (tipperId === request.creatorId) throw new TipError(403, 'self-tip');
      if (!isTipAmount(request.amountFairBaseUnits)) throw new TipError(422, 'invalid-amount');
      // A federated account has no Oxy account to hold a wallet, and a creator who switched tips off takes none.
      if ((await deps.isRemote(request.creatorId)) || !(await acceptsTips(request.creatorId))) {
        throw new TipError(409, 'creator-not-receiving');
      }
      if (request.postId) {
        // The post a tip is sent from must be this creator's.
        if ((await deps.postAuthorOf(request.postId)) !== request.creatorId) {
          throw new TipError(404, 'not-found');
        }
      }
      // A creator with no Peable wallet yet cannot be paid, and nothing is opened for them: their own device makes
      // it, never Mention, Oxy or Peable. Only a wallet Peable says does not exist is refused here; Peable
      // decides again when the order is opened.
      if ((await deps.wallet(request.creatorId)).state === 'missing') {
        throw new TipError(409, 'wallet-missing');
      }

      const network = await gateway.network(tipperId);
      const { tip: opened } = await insertTip({
        tipperOxyUserId: tipperId,
        creatorOxyUserId: request.creatorId,
        postId: request.postId ?? null,
        amountFairBaseUnits: request.amountFairBaseUnits,
        network,
        idempotencyKey: request.idempotencyKey,
      });
      if (
        opened.creatorOxyUserId !== request.creatorId ||
        opened.amountFairBaseUnits !== request.amountFairBaseUnits ||
        opened.postId !== (request.postId ?? null)
      ) {
        throw new TipError(409, 'idempotency-conflict');
      }

      let tip = opened;
      if (!tip.peableSessionId) {
        try {
          const account = await ensureAccount(tipperId, request.creatorId, tip.network);
          tip = (await attachTipAccount(tip.id, account.id)) ?? (await findTip(tip.id)) ?? tip;
          const created = await gateway.createSession({
            tipId: tip.id,
            tipperId,
            peableAccountId: account.id,
            amountFairBaseUnits: tip.amountFairBaseUnits,
          });
          const attached = await attachTipSession(tip.id, created.id);
          tip = attached ?? (await findTip(tip.id)) ?? tip;
        } catch (error) {
          // Peable said this tip can never be paid (no wallet, an amount below what the network relays): close it,
          // so the tipper's next attempt is a new one and nothing waits on it. Anything else may succeed on a retry.
          if (
            error instanceof TipError &&
            (error.code === 'wallet-missing' || error.code === 'amount-too-small')
          ) {
            forgetTipWallet(request.creatorId);
            await closeTip(tip.id, 'failed', deps.now(), null);
          }
          throw error;
        }
      }
      // Peable's own read decides what the payer is shown: a replayed create can predate the session's latest
      // state, and a resumed tip may have been paid or expired since.
      const read = await reconcileWithSession(tip);
      tip = read.tip;
      const session = read.session;
      const secret = session?.client_secret ?? null;
      const payable =
        tip.status === 'pending' &&
        session?.status === 'open' &&
        secret !== null &&
        secret.startsWith(`${session.id}_secret_`) &&
        session.expires_at > Math.floor(deps.now().getTime() / 1_000);
      return { tip: tipSummary(tip), clientSecret: payable ? secret : null };
    },

    /** A tip as its tipper or creator reads it; a tip still waiting asks Peable first. */
    async readTip(viewerId: string, tipId: string): Promise<TipSummary> {
      const tip = await findTip(tipId);
      if (!tip || (tip.tipperOxyUserId !== viewerId && tip.creatorOxyUserId !== viewerId)) {
        throw new TipError(404, 'not-found');
      }
      return tipSummary(tip.status === 'pending' ? await reconcileQuietly(tip) : tip);
    },

    /** Peable said a checkout session changed: read it. Unknown sessions are none of ours. */
    async handleSessionEvent(sessionId: string): Promise<void> {
      const tip = await findTipByPeableSession(sessionId);
      if (tip) await reconcileTip(tip);
    },
  };
}

export type TipService = ReturnType<typeof createTipService>;

export async function postAuthorOf(postId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ oxyUserId: posts.oxyUserId })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  return row?.oxyUserId ?? null;
}

async function tipPeople(ids: string[]): Promise<Map<string, TipPerson>> {
  const users = await resolveKnownUsers(ids);
  const people = new Map<string, TipPerson>();
  for (const [id, user] of users) {
    people.set(id, {
      id,
      username: user.username,
      displayName: user.name?.displayName,
      avatar: user.avatar ?? null,
    });
  }
  return people;
}

/** Tells the creator a tip arrived: one notification per tip, whoever settles it and however often. */
export async function notifyTipCreator(tip: TipRow): Promise<void> {
  await writeTipNotification({
    recipientId: tip.creatorOxyUserId,
    actorId: tip.tipperOxyUserId,
    type: 'tip',
    entityId: tip.id,
    entityType: 'tip',
  });
}

const remoteAccounts = createRemoteAccountClassifier(undefined, 'tips.recipient');

/** Whether `oxyUserId` is provably a federated account, which has no Oxy wallet to tip. */
export async function isRemoteAccount(oxyUserId: string): Promise<boolean> {
  return (await remoteAccounts([oxyUserId])).has(oxyUserId);
}

export const tipService = createTipService({
  gateway: peableTipGateway,
  isRemote: isRemoteAccount,
  wallet: (id, read, options) => walletOf(id, read, options),
  notifyCreator: notifyTipCreator,
  postAuthorOf,
  people: tipPeople,
  now: () => new Date(),
});
