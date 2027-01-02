import type { AddressInfo } from 'node:net';
import { accountActorChainFromSession, type AgeBand } from '@oxy.so/contracts';
import { OxyServer } from '@oxy.so/core/server';
import express from 'express';
import { adultSafetyFixture } from './adultSafety';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (claims: Record<string, unknown>) =>
  `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    exp: Math.floor(Date.now() / 1000) + 300,
    ...claims,
  })}.fixture`;

/**
 * An Oxy that answers a person's session as the real one does: the ordinary check gives the user
 * without an age band and refuses a supervised account; only the safety session gives the band.
 */
export async function oxyWithSession(
  accountId: string,
  {
    ageBand,
    supervised = false,
    safetyDown = false,
  }: { ageBand?: AgeBand; supervised?: boolean; safetyDown?: boolean },
) {
  const sessionId = `session-${accountId}`;
  const user = { id: accountId, username: 'reader', name: { displayName: 'Reader' } };
  const answer = {
    valid: true,
    sessionId,
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    lastActivity: new Date().toISOString(),
    actor: accountActorChainFromSession({ subjectAccountId: accountId }),
  };
  const safetyActions: string[] = [];
  const api = express();
  api.use(express.json());
  api.post('/auth/service-token/workload/challenge', (_req, res) => res.json({ nonce: 'fixture' }));
  api.post('/auth/service-token/workload', (_req, res) =>
    res.json({ token: token({ authority: 'first_party' }), expiresIn: 300 }),
  );
  api.get('/session/validate-header/:sessionId', (_req, res) =>
    supervised
      ? res.status(401).json({ error: 'INVALID_SESSION' })
      : res.json({ data: { ...answer, user } }),
  );
  api.post('/safety/service/session', (req, res) => {
    safetyActions.push(req.body.action);
    if (safetyDown) return res.status(503).json({ error: 'UNAVAILABLE' });
    res.json({ ...answer, user: { ...user, ...(ageBand ? { ageBand } : {}) } });
  });
  // Nobody is blocked, restricted, followed or following.
  api.get(['/privacy/blocked', '/privacy/restricted', '/users/mutual-ids'], (_req, res) =>
    res.json({ data: [] }),
  );
  api.get(['/users/:id/following', '/users/:id/followers'], (_req, res) =>
    res.json({ data: [], pagination: { total: 0, limit: 100, offset: 0, hasMore: false } }),
  );
  // Everybody has a public profile, and every post the app itself allows is readable.
  api.get('/users/:id', (req, res) =>
    res.json({ data: { ...user, id: req.params.id, username: req.params.id } }),
  );
  api.post('/users/by-ids', (req, res) =>
    res.json({ data: req.body.ids.map((id: string) => ({ ...user, id, username: id })) }),
  );
  const { contentAccessBatch } = adultSafetyFixture();
  api.post('/safety/service/content-access-batch', async (req, res) => {
    res.json(await contentAccessBatch(req.body.input));
  });
  const server = api.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return {
    oxy: new OxyServer({
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      workloadCredentials: async () => ({
        AccessKeyId: 'ASIA_TEST',
        SecretAccessKey: 'fixture-only',
        Token: 'temporary-test',
      }),
    }),
    authorization: `Bearer ${token({ type: 'access', userId: accountId, sub: accountId, sessionId })}`,
    safetyActions,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
