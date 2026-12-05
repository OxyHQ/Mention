import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config';
import { requireInsightsEntitlement } from '../../middleware/insightsEntitlement';
import { hasMentionPlus } from '../../services/accounts/mentionPlusAccess';
import { ApiError } from '../../utils/error';

vi.mock('../../services/accounts/mentionPlusAccess', () => ({ hasMentionPlus: vi.fn() }));

const flags = { plusRequired: false, officialAccountIds: new Set<string>() };
vi.mock('../../config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../config')>();
  return {
    ...actual,
    config: {
      ...actual.config,
      get insights() {
        return flags;
      },
    },
  };
});

function insights(accountId = 'viewer', requesterAccountId?: string) {
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, {
      user: { id: accountId },
      mcp: { activeUserId: accountId, requesterAccountId },
    });
    next();
  });
  app.get('/', requireInsightsEntitlement, (_req, res) => res.sendStatus(200));
  app.use(((error, _req, res, next) => {
    if (error instanceof ApiError) res.sendStatus(error.statusCode);
    else next(error);
  }) satisfies ErrorRequestHandler);
  return request(app).get('/').set('X-Oxy-User-Id', 'official');
}

describe('advanced insights access', () => {
  beforeEach(() => {
    config.insights.plusRequired = false;
    config.insights.officialAccountIds.clear();
    vi.mocked(hasMentionPlus).mockReset();
  });

  it('lets everyone read while enforcement is off without an entitlement request', async () => {
    await insights().expect(200);
    expect(hasMentionPlus).not.toHaveBeenCalled();
  });

  it('requires Plus from the official accounts that are exempt from scheduling limits', async () => {
    flags.plusRequired = true;
    flags.officialAccountIds.add('official');
    vi.mocked(hasMentionPlus).mockResolvedValue(false);
    await insights('official', 'operator').expect(403);
    expect(hasMentionPlus).toHaveBeenCalledWith({
      accountId: 'official',
      requesterAccountId: 'operator',
    });
  });

  it('checks the verified MCP account and admits it only with Plus', async () => {
    flags.plusRequired = true;
    flags.officialAccountIds.add('official');
    vi.mocked(hasMentionPlus).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await insights().expect(403);
    await insights().expect(200);
    expect(hasMentionPlus).toHaveBeenCalledWith({ accountId: 'viewer' });
  });

  it('reports an entitlement outage as retryable', async () => {
    flags.plusRequired = true;
    vi.mocked(hasMentionPlus).mockRejectedValueOnce(new Error('Oxy unavailable'));
    await insights().expect(503);
  });
});
