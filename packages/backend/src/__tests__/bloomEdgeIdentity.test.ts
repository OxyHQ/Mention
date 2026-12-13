import { describe, expect, it } from 'bun:test';
import express, { type Request } from 'express';
import request from 'supertest';
import { oxyTrustProxy } from '@oxy.so/core/server';
import { bloomEdgeIdentity, sameKey } from '../middleware/bloomEdgeIdentity';
import { hashedIpKey } from '../utils/ipKey';

const KEY = 'k'.repeat(40);
/** The zones' own proof for `CF-IPCountry`, never the Worker's key. */
const ORIGIN = 'o'.repeat(40);
const CRAWLER = 'x-verified-bot';

/** An app shaped like `createApp`'s head: trust proxy, then the edge identity, then a reader of what it set. */
function appWith(key: string | undefined, originKey: string | undefined) {
  const app = express();
  app.set('trust proxy', oxyTrustProxy);
  app.use(bloomEdgeIdentity(key, CRAWLER, originKey));
  app.get('/probe', (req: Request, res) => {
    res.json({
      ip: req.ip,
      ips: req.ips,
      crawler: req.get(CRAWLER) ?? null,
      edgeKey: req.get('x-bloom-edge-key') ?? null,
      clientIp: req.get('x-bloom-client-ip') ?? null,
      verifiedBot: req.get('x-bloom-verified-bot') ?? null,
      country: req.get('cf-ipcountry') ?? null,
      clientCountry: req.get('x-bloom-client-country') ?? null,
      zoneProof: req.get('x-cloudflare-origin-key') ?? null,
      limiterKey: hashedIpKey(req),
    });
  });
  return app;
}

async function probe(
  key: string | undefined,
  headers: Record<string, string>,
  originKey: string | null = ORIGIN,
) {
  let call = request(appWith(key, originKey ?? undefined)).get('/probe');
  for (const [name, value] of Object.entries(headers)) call = call.set(name, value);
  const response = await call.expect(200);
  return response.body as Record<string, unknown>;
}

describe('the Bloom edge identity', () => {
  it("takes the reader's country from the Worker, never the Worker's own", async () => {
    const forwarded = await probe(KEY, {
      'X-Bloom-Edge-Key': KEY,
      'X-Bloom-Client-Country': 'es',
      'CF-IPCountry': 'US',
    });
    expect(forwarded.country).toBe('ES');
    expect(forwarded.clientCountry).toBeNull();
    // A Worker that sends none leaves the country unknown.
    expect(
      (await probe(KEY, { 'X-Bloom-Edge-Key': KEY, 'CF-IPCountry': 'US' })).country,
    ).toBeNull();
    // Without the key the Worker's header counts for nothing.
    const untrusted = await probe(KEY, {
      'X-Bloom-Client-Country': 'ES',
      'CF-IPCountry': 'US',
      'X-Cloudflare-Origin-Key': ORIGIN,
    });
    expect(untrusted.country).toBe('US');
    expect(untrusted.clientCountry).toBeNull();
  });

  it("keeps Cloudflare's country only on a request that proves it crossed the zone", async () => {
    const proven = await probe(KEY, { 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': ORIGIN });
    expect(proven.country).toBe('US');
    // The proof never travels further than this middleware.
    expect(proven.zoneProof).toBeNull();
    // Another Cloudflare customer's Worker can reach the origin with any country: without
    // the proof, or with a wrong one, the country is unknown.
    expect((await probe(KEY, { 'CF-IPCountry': 'US' })).country).toBeNull();
    const forged = await probe(KEY, {
      'CF-IPCountry': 'US',
      'X-Cloudflare-Origin-Key': 'x'.repeat(40),
    });
    expect(forged.country).toBeNull();
    expect(forged.zoneProof).toBeNull();
    // The Worker's key is no proof of the zone: each key proves one thing.
    expect(
      (await probe(KEY, { 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': KEY })).country,
    ).toBeNull();
    // With no zone key configured nothing can prove it.
    expect(
      (await probe(KEY, { 'CF-IPCountry': 'US', 'X-Cloudflare-Origin-Key': ORIGIN }, null)).country,
    ).toBeNull();
  });

  it('trusts the reader address and verdict when the Worker presents the key', async () => {
    const baseline = await probe(KEY, {});
    const body = await probe(KEY, {
      'X-Bloom-Edge-Key': KEY,
      'X-Bloom-Client-IP': '203.0.113.7',
      'X-Bloom-Verified-Bot': '1',
      [CRAWLER]: '0',
    });
    expect(body.ip).toBe('203.0.113.7');
    expect(body.ips).toEqual(['203.0.113.7']);
    expect(body.crawler).toBe('1');
    // Per-address limiters key on the reader, not on the Worker.
    expect(body.limiterKey).not.toBe(baseline.limiterKey);
    expect(
      (await probe(KEY, { 'X-Bloom-Edge-Key': KEY, 'X-Bloom-Client-IP': '203.0.113.7' }))
        .limiterKey,
    ).toBe(body.limiterKey);
    // The proof never travels further than this middleware.
    expect(body.edgeKey).toBeNull();
    expect(body.clientIp).toBeNull();
    expect(body.verifiedBot).toBeNull();
  });

  it('takes an IPv6 reader and a 0 verdict', async () => {
    const body = await probe(KEY, {
      'X-Bloom-Edge-Key': KEY,
      'X-Bloom-Client-IP': '2001:db8::42',
      'X-Bloom-Verified-Bot': '0',
      [CRAWLER]: '1',
    });
    expect(body.ip).toBe('2001:db8::42');
    expect(body.crawler).toBe('0');
  });

  it('drops the Worker subrequest verdict when the Worker sends none', async () => {
    const body = await probe(KEY, { 'X-Bloom-Edge-Key': KEY, [CRAWLER]: '1' });
    expect(body.crawler).toBeNull();
  });

  it('ignores a client address that is not an IP literal', async () => {
    const plain = await probe(KEY, {});
    const body = await probe(KEY, {
      'X-Bloom-Edge-Key': KEY,
      'X-Bloom-Client-IP': 'not-an-ip, 203.0.113.7',
    });
    expect(body.ip).toBe(plain.ip);
    expect(body.clientIp).toBeNull();
  });

  it('strips the headers and changes nothing with a wrong or missing key', async () => {
    const plain = await probe(KEY, { [CRAWLER]: '0' });
    for (const headers of [
      {
        'X-Bloom-Edge-Key': 'wrong',
        'X-Bloom-Client-IP': '203.0.113.7',
        'X-Bloom-Verified-Bot': '1',
      },
      {
        'X-Bloom-Edge-Key': `${KEY}x`,
        'X-Bloom-Client-IP': '203.0.113.7',
        'X-Bloom-Verified-Bot': '1',
      },
      { 'X-Bloom-Client-IP': '203.0.113.7', 'X-Bloom-Verified-Bot': '1' },
    ]) {
      const body = await probe(KEY, { ...headers, [CRAWLER]: '0' });
      expect(body.ip).toBe(plain.ip);
      expect(body.limiterKey).toBe(plain.limiterKey);
      expect(body.crawler).toBe('0');
      expect(body.edgeKey).toBeNull();
      expect(body.clientIp).toBeNull();
      expect(body.verifiedBot).toBeNull();
    }
  });

  it('always strips them when no key is configured', async () => {
    const plain = await probe(undefined, {});
    const body = await probe(undefined, {
      'X-Bloom-Edge-Key': KEY,
      'X-Bloom-Client-IP': '203.0.113.7',
      'X-Bloom-Verified-Bot': '1',
    });
    expect(body.ip).toBe(plain.ip);
    expect(body.crawler).toBeNull();
    expect(body.edgeKey).toBeNull();
    expect(body.clientIp).toBeNull();
  });

  it('compares keys of different lengths without throwing', () => {
    expect(sameKey('short', KEY)).toBe(false);
    expect(sameKey('', KEY)).toBe(false);
    expect(sameKey(KEY, KEY)).toBe(true);
    expect(sameKey(`${KEY.slice(1)}j`, KEY)).toBe(false);
  });
});
