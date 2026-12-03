import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import {
  signRequest,
  type HttpSignatureSigner,
  type SignatureEvaluation,
} from '@oxy.so/federation';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The inbound signature policy (`FEDERATION_SIGNATURE_POLICY`): what the switch
 * does to a delivery at the shared inbox, wired as `engine.routes.ts` wires it,
 * and what its evaluations are counted as.
 */

const mocks = vi.hoisted(() => ({
  fetchPublicKey: vi.fn(),
  enqueueInboxActivity: vi.fn(),
}));

vi.mock('express-rate-limit', () => ({
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../middleware/rateLimitStore', () => ({ RedisStore: class {} }));
vi.mock('../../../queue/producers', () => ({
  enqueueInboxActivity: (...args: unknown[]) => mocks.enqueueInboxActivity(...args),
}));
vi.mock('../../../connectors/activitypub/actor.service', () => ({
  actorService: { fetchPublicKey: (...args: unknown[]) => mocks.fetchPublicKey(...args) },
}));
vi.mock('../../../connectors/activitypub/inbox.service', () => ({
  inboxProcessingService: { processInboxActivity: vi.fn() },
}));

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const ACTOR = 'https://remote.example/users/bob';
const KEY_ID = `${ACTOR}#main-key`;
const ACTIVITY = JSON.stringify({
  id: 'https://remote.example/activities/1',
  type: 'Like',
  actor: ACTOR,
  object: 'https://mention.earth/ap/users/alice/posts/1',
});

const sign: HttpSignatureSigner = async (_keyId, signingString) =>
  crypto.createSign('sha256').update(signingString).sign(privateKey, 'base64');

interface Delivery {
  headers: Record<string, string>;
  body: string;
}

/** A delivery signed for `host`, covering the body unless `coverBody` is false. */
async function delivery(host: string, { coverBody = true } = {}): Promise<Delivery> {
  const headers = await signRequest(
    sign,
    KEY_ID,
    'POST',
    `https://${host}/ap/inbox`,
    coverBody ? ACTIVITY : undefined,
  );
  return { headers: { ...headers, 'User-Agent': 'Mastodon/4.4.0' }, body: ACTIVITY };
}

type Mode = 'off' | 'report' | 'enforce';

/** The real actor router under one switch value, with that load's metrics registry. */
async function load(mode: Mode) {
  vi.resetModules();
  vi.doMock('../../../config', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../config')>();
    return {
      ...actual,
      config: {
        ...actual.config,
        federation: { ...actual.config.federation, signaturePolicy: mode },
      },
    };
  });
  const { actorRouter } = await import('../../../connectors/activitypub/routes/engine.routes');
  const { metrics } = await import('../../../utils/metrics');
  vi.doUnmock('../../../config');

  const app = express();
  // As `app.ts` does: the bytes a digest covers are kept beside the parsed body.
  app.use(
    express.json({
      type: () => true,
      verify: (req: express.Request & { rawBody?: string }, _res, buffer) => {
        req.rawBody = buffer.toString('utf8');
      },
    }),
  );
  app.use('/ap', actorRouter);
  const post = ({ headers, body }: Delivery) =>
    request(app)
      .post('/ap/inbox')
      .set({ 'Content-Type': 'application/activity+json', ...headers })
      .send(body);
  return { post, metrics };
}

// The first load transforms the router's whole module graph, which on a loaded
// runner takes most of a test's time limit: paid here, so no test's time holds it.
beforeAll(async () => {
  await load('off');
});

beforeEach(() => {
  mocks.fetchPublicKey.mockReset().mockResolvedValue({ publicKeyPem: PUBLIC_PEM, actorUri: ACTOR });
  mocks.enqueueInboxActivity.mockReset().mockResolvedValue(true);
});

describe('FEDERATION_SIGNATURE_POLICY at the inbox', () => {
  it('defaults to report, and gives the verdicts off gives', async () => {
    const forged = await delivery('mention.earth');
    forged.headers.Signature = forged.headers.Signature.replace(
      /signature="[^"]+"/,
      `signature="${Buffer.from('forged').toString('base64')}"`,
    );
    const altered = await delivery('mention.earth');
    altered.body = ACTIVITY.replace('/posts/1', '/posts/2');
    const cases = {
      compliant: await delivery('mention.earth'),
      otherHost: await delivery('elsewhere.example'),
      bodyNotCovered: await delivery('mention.earth', { coverBody: false }),
      forged,
      altered,
    };

    const verdicts = async (mode: Mode) => {
      const { post, metrics } = await load(mode);
      const statuses: Record<string, number> = {};
      for (const [name, sent] of Object.entries(cases)) statuses[name] = (await post(sent)).status;
      return { statuses, series: metrics.getSeries('federation_signature_evaluation_total') };
    };

    const off = await verdicts('off');
    const report = await verdicts('report');

    expect(off.statuses).toEqual({
      compliant: 202,
      otherHost: 202,
      bodyNotCovered: 202,
      forged: 401,
      altered: 401,
    });
    expect(report.statuses).toEqual(off.statuses);
    expect(off.series).toEqual([]);
    expect(report.series.reduce((total, series) => total + series.sum, 0)).toBe(5);
    expect(new Set(report.series.map((series) => series.labels.mode))).toEqual(new Set(['report']));
  });

  it('expects the federation domain and the API host, however the delivery arrived', async () => {
    const { post, metrics } = await load('report');
    const direct = await delivery('api.mention.earth');
    // Through the apex: the origin Host is rewritten, the signed one forwarded.
    const forwarded = await delivery('mention.earth');
    forwarded.headers.Host = 'api.mention.earth';
    forwarded.headers['X-Forwarded-Host'] = 'mention.earth';

    for (const sent of [await delivery('mention.earth'), direct, forwarded]) {
      expect((await post(sent)).status).toBe(202);
    }

    expect(metrics.getSeries('federation_signature_violation_total')).toEqual([]);
    expect(
      metrics.getCounter('federation_signature_evaluation_total', {
        mode: 'report',
        outcome: 'accepted',
        software: 'mastodon',
        compliant: 'true',
      }),
    ).toBe(3);
  });

  it('counts what an accepted delivery lacked, naming its sender', async () => {
    const { post, metrics } = await load('report');

    expect((await post(await delivery('elsewhere.example'))).status).toBe(202);

    expect(metrics.getSeries('federation_signature_violation_total')).toEqual([
      expect.objectContaining({
        labels: {
          mode: 'report',
          outcome: 'accepted',
          software: 'mastodon',
          sender_host: 'remote.example',
          violation: 'host-unexpected',
        },
        sum: 1,
      }),
    ]);
  });

  it('enforce refuses a delivery short of the minimum before reading its key', async () => {
    const { post, metrics } = await load('enforce');

    expect((await post(await delivery('elsewhere.example'))).status).toBe(401);
    expect((await post(await delivery('mention.earth', { coverBody: false }))).status).toBe(401);
    expect(mocks.fetchPublicKey).not.toHaveBeenCalled();
    expect(mocks.enqueueInboxActivity).not.toHaveBeenCalled();
    expect(
      new Set(
        metrics
          .getSeries('federation_signature_violation_total')
          .map((series) => series.labels.sender_host),
      ),
    ).toEqual(new Set(['unauthenticated']));

    expect((await post(await delivery('mention.earth'))).status).toBe(202);
  });
});

describe('signature evaluation counts', () => {
  function evaluation(over: Partial<SignatureEvaluation> = {}): SignatureEvaluation {
    return {
      mode: 'report',
      violations: ['date-skew'],
      outcome: 'accepted',
      method: 'POST',
      keyId: KEY_ID,
      senderHost: 'remote.example',
      software: 'mastodon',
      signedHeaders: ['(request-target)', 'host', 'date', 'digest'],
      ...over,
    };
  }

  async function recorder() {
    vi.resetModules();
    const policy = await import('../../../connectors/activitypub/inboundSignaturePolicy');
    const { metrics } = await import('../../../utils/metrics');
    const record = policy.createSignatureEvaluationRecorder();
    const violations = () => metrics.getSeries('federation_signature_violation_total');
    return { ...policy, metrics, record, violations };
  }

  it('counts a request once, and each thing it lacks once', async () => {
    const { record, metrics, violations } = await recorder();

    record(evaluation({ violations: ['host-not-signed', 'digest-missing'] }));
    record(evaluation({ violations: [] }));

    expect(
      metrics
        .getSeries('federation_signature_evaluation_total')
        .map((series) => [series.labels.compliant, series.sum]),
    ).toEqual([
      ['false', 1],
      ['true', 1],
    ]);
    expect(violations().map((series) => series.labels.violation)).toEqual([
      'host-not-signed',
      'digest-missing',
    ]);
  });

  it('never records the host a rejected request claims', async () => {
    const { record, violations, MAX_NAMED_SENDERS } = await recorder();

    for (let i = 0; i < MAX_NAMED_SENDERS + 1; i += 1) {
      record(evaluation({ outcome: 'rejected', senderHost: `claimed-${i}.example` }));
    }
    record(evaluation({ senderHost: 'proved.example' }));

    expect(violations().map((series) => [series.labels.sender_host, series.sum])).toEqual([
      ['unauthenticated', MAX_NAMED_SENDERS + 1],
      ['proved.example', 1],
    ]);
  });

  it('names a bounded number of senders, and keeps naming those it has', async () => {
    const { record, violations, MAX_NAMED_SENDERS } = await recorder();

    for (let i = 0; i < MAX_NAMED_SENDERS + 3; i += 1) {
      record(evaluation({ senderHost: `sender-${i}.example` }));
    }
    record(evaluation({ senderHost: 'sender-0.example' }));

    const hosts = new Map(violations().map((s) => [s.labels.sender_host, s.sum]));
    expect(hosts.size).toBe(MAX_NAMED_SENDERS + 1);
    expect(hosts.get('other')).toBe(3);
    expect(hosts.get('sender-0.example')).toBe(2);
  });

  it('keeps every label set it can produce under the metric ceiling', async () => {
    const { record, violations, MAX_NAMED_SENDERS } = await recorder();
    const softwares = Array.from({ length: 21 }, (_, i) => `software-${i}`);
    const lacks = Array.from({ length: 17 }, (_, i) => `violation-${i}`);
    const full = (software: string, senderHost: string, outcome: 'accepted' | 'rejected') =>
      record({
        ...evaluation({ outcome, senderHost }),
        software: software as SignatureEvaluation['software'],
        violations: lacks as SignatureEvaluation['violations'],
      });

    // The worst case: every named place taken, then each software also unnamed
    // and unauthenticated.
    for (let i = 0; i < MAX_NAMED_SENDERS; i += 1) full('software-0', `n${i}.example`, 'accepted');
    for (const software of softwares) {
      full(software, 'late.example', 'accepted');
      full(software, 'claimed.example', 'rejected');
    }

    expect(violations()).toHaveLength((MAX_NAMED_SENDERS + 21) * 17 + 21 * 17);
    expect(violations().some((series) => series.labels.violation === 'other')).toBe(false);
  });

  it('does not put an unusable host into a label', async () => {
    const { record, violations } = await recorder();

    record(evaluation({ senderHost: `${'a'.repeat(70)}.example` }));
    record(evaluation({ senderHost: null }));

    expect(violations().map((series) => [series.labels.sender_host, series.sum])).toEqual([
      ['other', 2],
    ]);
  });

  it('builds no policy when off, and lists each expected host once', async () => {
    const { buildInboundSignaturePolicy } = await recorder();
    const expectedHosts = ['mention.earth', 'Mention.Earth', 'api.mention.earth'];

    expect(buildInboundSignaturePolicy({ mode: 'off', expectedHosts })).toBeUndefined();
    expect(buildInboundSignaturePolicy({ mode: 'report', expectedHosts })).toMatchObject({
      mode: 'report',
      expectedHosts: ['mention.earth', 'api.mention.earth'],
    });
  });
});

describe('FEDERATION_SIGNATURE_POLICY', () => {
  it('is a constant, and production runs it at report', async () => {
    const { parseRuntimeEnvironment } = await import('../../../config');
    expect(parseRuntimeEnvironment({}).FEDERATION_SIGNATURE_POLICY).toBe('report');
    expect(
      parseRuntimeEnvironment({ FEDERATION_SIGNATURE_POLICY: 'enforce' })
        .FEDERATION_SIGNATURE_POLICY,
    ).toBe('report');
  });
});
