/**
 * `copyright` is a report category with a legal route of its own (a § 512(c) notice on Oxy's
 * form): the report is stored as a receipt, and no jury is ever asked about it.
 */
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closePostgres, connectPostgres, type Database } from '../../../db/postgres';
import { moderationOutbox, reports } from '../../../db/schema/moderation';
import { createReport } from '../../../services/moderation/ReportIntakeService';
import {
  allegationsForCategories,
  juryReportCategories,
} from '../../../services/moderation/reportTaxonomy';

let db: Database;
const reportIds: string[] = [];

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  for (const id of reportIds.splice(0)) await db.delete(reports).where(eq(reports.id, id));
});

afterAll(async () => {
  await closePostgres();
});

async function outboxOf(reportId: string) {
  return db.select().from(moderationOutbox).where(eq(moderationOutbox.payloadReportId, reportId));
}

describe('the copyright report category', () => {
  it('names no allegation: a jury is never asked a legal question', () => {
    expect(juryReportCategories(['copyright', 'spam'])).toEqual(['spam']);
    expect(allegationsForCategories(['copyright', 'spam'])).toEqual(['integrity.spam']);
    expect(allegationsForCategories(['copyright'])).toEqual([]);
  });

  it('is stored as a receipt that nothing delivers when it is the only category', async () => {
    const { report, outboxEventId } = await createReport({
      reporter: `reporter-${randomUUID()}`,
      reportedType: 'post',
      reportedId: randomUUID(),
      categories: ['copyright'],
    });
    reportIds.push(report.id);

    expect(report.categories).toEqual(['copyright']);
    expect(report.localStatus).toBe('received');
    expect(report.localStatusReason).toContain('legal notice');
    expect(outboxEventId).toBeUndefined();
    expect(await outboxOf(report.id)).toHaveLength(0);
  });

  it('still goes to the jury for what else it names', async () => {
    const { report, outboxEventId } = await createReport({
      reporter: `reporter-${randomUUID()}`,
      reportedType: 'post',
      reportedId: randomUUID(),
      categories: ['copyright', 'harassment'],
    });
    reportIds.push(report.id);

    expect(report.localStatus).toBe('queued');
    expect(outboxEventId).toBeDefined();
    expect(await outboxOf(report.id)).toHaveLength(1);
  });
});
