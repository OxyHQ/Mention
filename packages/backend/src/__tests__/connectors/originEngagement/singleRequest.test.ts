/**
 * A budgeted ActivityPub read is one request. The signed fetch repeats an
 * instance-signed request unsigned when the server answers 5xx; `once` does not.
 */

import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn() }));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
}));
vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: vi.fn(async () => ({ keyId: 'https://mention.test/ap/actor#main-key' })),
  signViaOxy: vi.fn(async () => 'signature'),
  signRequest: vi.fn(),
}));

import { signedFetch } from '../../../connectors/activitypub/helpers';

beforeEach(() => {
  mocks.safeFetch.mockReset();
  mocks.safeFetch.mockImplementation(async () => ({
    status: 500,
    headers: {},
    response: Readable.from([]),
  }));
});

describe('signedFetch', () => {
  it('repeats an ordinary request unsigned on a 5xx', async () => {
    await signedFetch('https://a.example/notes/1', 'application/activity+json');
    expect(mocks.safeFetch).toHaveBeenCalledTimes(2);
  });

  it('sends exactly one, signed, with `once`', async () => {
    const response = await signedFetch('https://a.example/notes/1', 'application/activity+json', {
      once: true,
    });
    expect(response.status).toBe(500);
    expect(mocks.safeFetch).toHaveBeenCalledTimes(1);
    expect(mocks.safeFetch.mock.calls[0][1].headers).toHaveProperty('Signature');
  });
});
