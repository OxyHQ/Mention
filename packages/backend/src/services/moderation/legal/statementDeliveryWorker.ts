import type { ModerationOutboxEvent } from '../../../db/moderation/moderationOutboxRepository';
import {
  findModerationStatement,
  markStatementDelivered,
  markStatementEventDelivered,
  markStatementUndeliverable,
  pendingStatementEvents,
} from '../../../db/moderation/moderationStatementRepository';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { writeModerationNotification } from '../../../utils/notificationUtils';
import { ModerationDeliveryRejectedError } from '../ModerationDeliveryWorker';
import { isPermanentOxyRefusal, oxyErrorInfo } from './oxyErrors';
import { oxyModerationApi, type OxyModerationApi } from './oxyModerationClient';
import type { StatementEventCreate, StatementOfReasonsCreate } from './oxyModerationContract';

/**
 * `statement.deliver`: tell Oxy about a statement of reasons and what happened to it since.
 *
 * At-least-once and idempotent at both ends: Oxy answers a repeated `idempotencyKey` with
 * the statement it already wrote (`200`, `replayed`), and an event's key is stored with
 * the event. A refusal no retry can change (the account no longer exists, a key used for
 * a different body) is recorded on the statement and the event completes, so it does not
 * dead-letter a queue that has nothing to retry; anything else (Oxy down, a deploy that
 * has not shipped the route yet, a scope not granted yet) throws and backs off.
 *
 * The Mention notification is written once Oxy has the statement, because its link is
 * Oxy's statement id (the appeal screen's deep link), and again after each step Oxy has
 * been told, so the inbox shows the latest news about the case.
 */

export interface StatementDeliveryDependencies {
  api: OxyModerationApi;
  notify: (recipientId: string, oxyStatementId: string) => Promise<void>;
}

const defaultDependencies: StatementDeliveryDependencies = {
  api: oxyModerationApi,
  notify: writeModerationNotification,
};

export async function deliverStatementOutboxEvent(
  event: ModerationOutboxEvent,
  deps: StatementDeliveryDependencies = defaultDependencies,
): Promise<void> {
  const statementId = event.payload.statementId;
  if (statementId === undefined) {
    throw new ModerationDeliveryRejectedError('A statement.deliver event carried no statementId.');
  }
  let statement = await findModerationStatement(statementId);
  if (!statement) {
    logger.warn('[Moderation] statement delivery event has no statement', { statementId });
    return;
  }
  // Refused earlier for good: nothing here can be told to Oxy.
  if (statement.deliveryError !== null && statement.oxyStatementId === null) return;

  if (statement.oxyStatementId === null) {
    let created: Awaited<ReturnType<OxyModerationApi['createStatement']>>;
    try {
      created = await deps.api.createStatement(statement.request as StatementOfReasonsCreate);
    } catch (error: unknown) {
      const info = oxyErrorInfo(error);
      if (!isPermanentOxyRefusal(info)) throw error;
      await markStatementUndeliverable(
        statement.id,
        `Oxy refused the statement: ${info.status ?? '?'} ${info.code ?? info.message}`,
      );
      metrics.incrementCounter('moderation_statement_delivery_total', 1, { result: 'refused' });
      logger.error('[Moderation] Oxy refused a statement of reasons; the author was not told', {
        statementId: statement.id,
        status: info.status,
        code: info.code,
      });
      return;
    }
    await markStatementDelivered(statement.id, {
      statementId: created.id,
      reference: created.reference,
    });
    statement = { ...statement, oxyStatementId: created.id, oxyReference: created.reference };
    metrics.incrementCounter('moderation_statement_delivery_total', 1, {
      result: created.replayed ? 'replayed' : 'created',
    });
    await deps.notify(statement.subjectOxyUserId, created.id);
  }

  const oxyStatementId = statement.oxyStatementId;
  if (oxyStatementId === null) return;
  for (const pending of await pendingStatementEvents(statement.id)) {
    const body: StatementEventCreate = {
      idempotencyKey: pending.idempotencyKey,
      type: pending.type,
      data: pending.data as StatementEventCreate['data'],
    };
    try {
      await deps.api.appendStatementEvent(oxyStatementId, body);
    } catch (error: unknown) {
      const info = oxyErrorInfo(error);
      if (!isPermanentOxyRefusal(info)) throw error;
      // The step cannot be told; do not hold the ones behind it.
      logger.error('[Moderation] Oxy refused a statement event', {
        statementId: statement.id,
        type: pending.type,
        status: info.status,
        code: info.code,
      });
    }
    await markStatementEventDelivered(pending.id);
    await deps.notify(statement.subjectOxyUserId, oxyStatementId);
  }
}
