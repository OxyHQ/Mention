import { describe, expect, it, mock } from 'bun:test';
import { createSign, generateKeyPairSync } from 'node:crypto';
import { signRequest } from '@oxy.so/federation';
import express from 'express';
import request from 'supertest';
import { federationMoveInboxRouter } from '../../../connectors/activitypub/routes/federationMoveInbox';

const actor = 'https://sandbox.example/users/follower';
const keyId = `${actor}#main-key`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const inbox = '/ap/users/qa/inbox';
const target = 'https://mention.org/ap/users/qa';
const follow = { type: 'Follow', id: `${actor}/follows/1`, actor, object: target };

function harness(accountId: string | null = 'qa-id') {
  const resolveMovingAccount = mock(async () => accountId);
  const processFollow = mock(async () => undefined);
  const app = express();
  app.use(express.json({ type: 'application/activity+json' }));
  app.use(
    '/ap',
    federationMoveInboxRouter({
      enabled: true,
      resolveMovingAccount,
      processFollow,
      fetchPublicKey: async (id) =>
        id === keyId
          ? {
              actorUri: actor,
              publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
            }
          : null,
    }),
  );
  async function post(data: Record<string, unknown>, path = inbox) {
    const body = JSON.stringify(data);
    const headers = await signRequest(
      async (_id, signingString) =>
        createSign('sha256').update(signingString).sign(privateKey, 'base64'),
      keyId,
      'POST',
      `https://mention.org${path}`,
      body,
    );
    return request(app)
      .post(path)
      .set('Host', 'mention.org')
      .set(headers)
      .type('application/activity+json')
      .send(body);
  }
  return { app, processFollow, resolveMovingAccount, post };
}

describe('the destination migration inbox', () => {
  it('handles a verified Follow and a verified Undo that addresses the same actor', async () => {
    const { post, resolveMovingAccount, processFollow } = harness();
    const response = await post(follow);
    expect(response.status).toBe(202);
    expect(response.headers['ratelimit-limit']).toBe('120');
    const undo = { type: 'Undo', id: `${actor}/undo/1`, actor, object: follow };
    expect((await post(undo)).status).toBe(202);
    expect(resolveMovingAccount).toHaveBeenCalledWith('qa', target);
    expect(processFollow).toHaveBeenCalledWith(
      'qa-id',
      undo,
      actor,
      expect.objectContaining({ type: 'Undo', id: follow.id }),
    );
  });

  it('refuses unsigned requests, requests for nonmoving accounts and mismatched or unrelated activities', async () => {
    const { app, post, processFollow } = harness(null);
    await request(app).post(inbox).type('application/activity+json').send(follow).expect(401);
    expect((await post(follow)).status).toBe(404);
    expect((await post({ ...follow, object: 'https://mention.earth/ap/users/qa' })).status).toBe(
      400,
    );
    expect((await post(follow, '/ap/users/other/inbox')).status).toBe(400);
    expect((await post({ ...follow, type: 'Like' })).status).toBe(400);
    expect((await post({ type: 'Undo', actor, object: { ...follow, actor: target } })).status).toBe(
      400,
    );
    expect(processFollow).not.toHaveBeenCalled();
  });

  it('asks the sender to retry if the separately signed Accept could not be delivered', async () => {
    const { post, processFollow } = harness();
    processFollow.mockImplementationOnce(async () => {
      throw new Error('inbox unavailable');
    });
    const response = await post(follow);
    expect(response.status).toBe(503);
    expect(response.headers['retry-after']).toBe('60');
  });
});
