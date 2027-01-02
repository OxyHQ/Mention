/**
 * Creator tips in FairCoin (docs/tips.md): a creator's opt-in, and a tip from one person to another.
 *
 * ## Non-custodial
 *
 * The tipper's wallet pays the Peable wallet of the creator's own Oxy account, in one transaction. Mention
 * records the tip so both people see it settled; it holds no balance, converts nothing and takes no fee.
 *
 * ## Peable decides, and is always re-read
 *
 * A creator becomes eligible only when Peable's own read of their connected account says the FairCoin half is
 * `active`, and a tip is settled only when Peable's own read of its Checkout Session and payment say it was
 * paid. A webhook body, a return URL or a client's word decides nothing: each of them only says WHEN to read
 * Peable again. That is what makes a replayed, forged-late or out-of-order delivery harmless, and it is why
 * the same {@link TipService.reconcileTip} serves the webhook, the tipper's status read and the creator's
 * refresh.
 */
import { eq } from 'drizzle-orm';
import {
  isTipAmount,
  type ReceivedTip,
  type StartTipRequest,
  type TipAccountLink,
  type TipCheckout,
  type TipPerson,
  type TipSettings,
  type TipSummary,
} from '@mention/shared-types/tips';
import type { CheckoutSession, ConnectedAccount } from '@peable.to/sdk';
import { config } from '../../config';
import {
  applyCreatorTipAccountState,
  attachTipSession,
  closeTip,
  findCreatorTipAccount,
  findCreatorTipAccountByPeableId,
  findTip,
  findTipByPeableSession,
  insertCreatorTipAccount,
  insertTip,
  pendingTipsFor,
  receivedTipsFor,
  setCreatorTipsEnabled,
  type CreatorTipAccountRow,
  type TipRow,
} from '../../db/tips/tipRepository';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { writeTipNotification } from '../../utils/notificationUtils';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { logger } from '../../utils/logger';
import { invalidateTipEligibility } from './tipEligibility';
import { peableTipGateway, type TipGateway } from './peableTipGateway';
import { TipError, tipsUnavailable } from './tipError';

/** How many received tips the creator's settings list. */
export const RECENT_TIPS_LIMIT = 20;
/** How many waiting tips a creator's refresh settles. */
const REFRESH_PENDING_LIMIT = 20;

export interface TipServiceDeps {
  gateway: TipGateway;
  /** Where Peable sends the creator back to. */
  settingsUrl: () => string;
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

  /** Peable's read of the connected account, applied. The account must be this creator's own, on this network. */
  async function applyAccount(
    row: CreatorTipAccountRow,
    account: ConnectedAccount,
  ): Promise<CreatorTipAccountRow> {
    const faircoin = account.faircoin;
    if (
      account.id !== row.peableAccountId ||
      !faircoin ||
      faircoin.oxy_user_id !== row.oxyUserId ||
      faircoin.network !== row.network
    ) {
      logger.warn('[Tips] Peable answered an account that is not this creator’s');
      throw tipsUnavailable();
    }
    const state = faircoin.status === 'active' ? 'active' : 'pending';
    const updated = await applyCreatorTipAccountState(
      row.oxyUserId,
      state,
      faircoin.registered_at ? new Date(faircoin.registered_at * 1_000) : null,
      deps.now(),
    );
    invalidateTipEligibility(row.oxyUserId);
    return updated ?? row;
  }

  async function ensureAccount(creatorId: string): Promise<CreatorTipAccountRow> {
    const existing = await findCreatorTipAccount(creatorId);
    if (existing) return existing;
    const network = await gateway.network(creatorId);
    const account = await gateway.openAccount(creatorId, network);
    if (account.faircoin?.oxy_user_id !== creatorId || account.faircoin.network !== network) {
      logger.warn('[Tips] Peable opened an account that is not this creator’');
      throw tipsUnavailable();
    }
    const row = await insertCreatorTipAccount({
      oxyUserId: creatorId,
      peableAccountId: account.id,
      network,
    });
    return applyAccount(row, account);
  }

  /**
   * Checks a session is exactly the order this tip opened: the creator's account, in FAIR, for the amount,
   * FairCoin only, on the network the tip was made for. Anything else is refused, never settled.
   */
  function assertSession(tip: TipRow, account: CreatorTipAccountRow, session: CheckoutSession) {
    const sessionAmount = String(tip.amountFairBaseUnits);
    if (
      session.id !== tip.peableSessionId ||
      session.client_reference_id !== `mention-tip:${tip.id}` ||
      session.mode !== 'payment' ||
      session.currency !== 'FAIR' ||
      session.amount_total !== sessionAmount ||
      referenceOf(session.connected_account) !== account.peableAccountId ||
      session.livemode !== (tip.network === 'mainnet') ||
      session.payment_method_types.length !== 1 ||
      session.payment_method_types[0] !== 'faircoin'
    ) {
      logger.warn('[Tips] Peable answered a session that is not this tip’s', { tipId: tip.id });
      throw tipsUnavailable();
    }
  }

  function outcomeOf(
    tip: TipRow,
    account: CreatorTipAccountRow,
    session: CheckoutSession,
  ): Outcome {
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
        referenceOf(payment.connected_account) !== account.peableAccountId ||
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
    const account = await findCreatorTipAccount(tip.creatorOxyUserId);
    if (!account) return { tip, session: null };
    const session = await gateway.retrieveSession(tip.tipperOxyUserId, tip.peableSessionId);
    assertSession(tip, account, session);
    const outcome = outcomeOf(tip, account, session);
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

  /** The viewer's own opt-in and what they have received. */
  async function readSettings(creatorId: string): Promise<TipSettings> {
    const [row, received] = await Promise.all([
      findCreatorTipAccount(creatorId),
      receivedTipsFor(creatorId, RECENT_TIPS_LIMIT),
    ]);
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
    const status = !row ? 'not_linked' : row.state;
    return {
      status,
      enabled: row?.enabled ?? false,
      receiving: status === 'active' && row?.enabled === true,
      network: row?.network ?? null,
      confirmedAt: toIso(row?.confirmedAt),
      received: { count: received.count, fairBaseUnits: received.fairBaseUnits, recent },
    };
  }

  return {
    reconcileTip,
    readSettings,

    /**
     * Peable's own page, where the creator confirms that tips paid to them reach their own Peable wallet.
     * Opens the connected account first when this is the first time. A creator who is already confirmed has
     * nothing to confirm.
     */
    async startLinking(creatorId: string): Promise<TipAccountLink> {
      const row = await ensureAccount(creatorId);
      if (row.state === 'active') throw new TipError(409, 'already-linked');
      const settingsUrl = deps.settingsUrl();
      const link = await gateway.accountLink(creatorId, row.peableAccountId, {
        returnUrl: `${settingsUrl}?peable=return`,
        refreshUrl: `${settingsUrl}?peable=refresh`,
      });
      return { url: link.url, expiresAt: link.expiresAt.toISOString() };
    },

    /** Reads the creator's account from Peable now, and settles the tips still waiting on it. */
    async refreshCreator(creatorId: string): Promise<TipSettings> {
      const row = await findCreatorTipAccount(creatorId);
      if (row) {
        await applyAccount(row, await gateway.retrieveAccount(creatorId, row.peableAccountId));
        for (const tip of await pendingTipsFor(creatorId, REFRESH_PENDING_LIMIT)) {
          await reconcileQuietly(tip);
        }
      }
      return readSettings(creatorId);
    },

    /** The creator's own switch. Turning tips on needs a confirmed wallet; turning them off never does. */
    async setEnabled(creatorId: string, enabled: boolean): Promise<TipSettings> {
      const row = await findCreatorTipAccount(creatorId);
      if (!row) throw new TipError(409, 'creator-not-receiving');
      await setCreatorTipsEnabled(creatorId, enabled);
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
      const account = await findCreatorTipAccount(request.creatorId);
      if (!account || account.state !== 'active' || !account.enabled) {
        throw new TipError(409, 'creator-not-receiving');
      }
      if (request.postId) {
        // The post a tip is sent from must be this creator's.
        if ((await deps.postAuthorOf(request.postId)) !== request.creatorId) {
          throw new TipError(404, 'not-found');
        }
      }

      const { tip: opened } = await insertTip({
        tipperOxyUserId: tipperId,
        creatorOxyUserId: request.creatorId,
        postId: request.postId ?? null,
        amountFairBaseUnits: request.amountFairBaseUnits,
        network: account.network,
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
        const created = await gateway.createSession({
          tipId: tip.id,
          tipperId,
          peableAccountId: account.peableAccountId,
          amountFairBaseUnits: tip.amountFairBaseUnits,
        });
        const attached = await attachTipSession(tip.id, created.id);
        tip = attached ?? (await findTip(tip.id)) ?? tip;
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

    /** Peable said a connected account changed: read it. */
    async handleAccountEvent(peableAccountId: string): Promise<void> {
      const row = await findCreatorTipAccountByPeableId(peableAccountId);
      if (!row) return;
      await applyAccount(row, await gateway.retrieveAccount(row.oxyUserId, row.peableAccountId));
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

export const tipService = createTipService({
  gateway: peableTipGateway,
  settingsUrl: () => `${config.frontendUrl}/settings/tips`,
  notifyCreator: notifyTipCreator,
  postAuthorOf,
  people: tipPeople,
  now: () => new Date(),
});
