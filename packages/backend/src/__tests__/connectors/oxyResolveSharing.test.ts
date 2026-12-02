/**
 * Oxy resolves shared within a short window (`oxyIdentity.ts`).
 *
 * Mention asked Oxy to resolve the same actor several times within moments
 * (2,900 resolves for 2,050 distinct actors in 30 minutes, 2026-11-29). A
 * concurrent caller joins the question in flight; a successful answer answers
 * the same question for 60 s; a refusal is never shared; and no caller can
 * change another's answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oxyIdentityFixture } from '../helpers/oxyIdentityFixtures';

const { serviceRequest } = vi.hoisted(() => ({ serviceRequest: vi.fn() }));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ serviceRequest }),
}));

import {
  forgetOxyResolvesFor,
  observeOxySource,
  resolveOxyIdentity,
  setOxyResolveShareMsForTests,
} from '../../connectors/oxyIdentity';

const ACTOR = 'https://remote.example/users/ana';
const answer = () => ({
  ...oxyIdentityFixture({
    actorUri: ACTOR,
    transportAcct: 'ana@remote.example',
    canonicalAcct: 'ana@remote.example',
    network: 'remote.example',
  }),
  sourceDocument: { id: ACTOR, type: 'Person' },
});

beforeEach(() => {
  serviceRequest.mockReset();
  setOxyResolveShareMsForTests(60_000);
});
afterEach(() => {
  vi.useRealTimers();
  setOxyResolveShareMsForTests(0);
});

describe('Oxy resolve sharing', () => {
  it('asks once for concurrent callers of the same question', async () => {
    let release: (value: unknown) => void = () => undefined;
    serviceRequest.mockImplementation(() => new Promise((resolve) => (release = resolve)));
    const a = observeOxySource({ actorUri: ACTOR, protocol: 'activitypub' });
    const b = observeOxySource({ actorUri: ACTOR, protocol: 'activitypub' });
    release(answer());
    const [first, second] = await Promise.all([a, b]);
    expect(serviceRequest).toHaveBeenCalledTimes(1);
    expect(first.status).toBe(200);
    expect(second).toEqual(first);
  });

  it('answers the same question from the shared answer for 60 s, then asks again', async () => {
    vi.useFakeTimers({ now: new Date('2026-11-29T17:00:00Z'), toFake: ['Date'] });
    serviceRequest.mockResolvedValue(answer());
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    vi.setSystemTime(new Date('2026-11-29T17:00:59Z'));
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    expect(serviceRequest).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-11-29T17:01:00Z'));
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps different questions apart: another transport acct or a handle is asked', async () => {
    serviceRequest.mockResolvedValue(answer());
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    await resolveOxyIdentity({
      actorUri: ACTOR,
      transportAcct: 'ana@remote.example',
      protocol: 'activitypub',
    });
    await resolveOxyIdentity({ handle: 'ana@remote.example' });
    expect(serviceRequest).toHaveBeenCalledTimes(3);
  });

  it('never shares a refusal', async () => {
    serviceRequest.mockRejectedValueOnce(
      Object.assign(new Error('External actor could not be verified'), {
        status: 404,
        details: { sourceStatus: 410 },
      }),
    );
    serviceRequest.mockResolvedValueOnce(answer());
    await expect(observeOxySource({ actorUri: ACTOR, protocol: 'activitypub' })).resolves.toEqual({
      status: 410,
    });
    await expect(
      observeOxySource({ actorUri: ACTOR, protocol: 'activitypub' }),
    ).resolves.toMatchObject({ status: 200 });
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });

  it('gives every caller its own copy', async () => {
    serviceRequest.mockResolvedValue(answer());
    const first = await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    first.user.username = 'changed';
    const second = await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    expect(second.user.username).toBe('ana@remote.example');
  });

  it('forgets every shared answer about an actor once it is tombstoned, handle keys included', async () => {
    serviceRequest.mockResolvedValue(answer());
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    await resolveOxyIdentity({ handle: 'ana@remote.example' });
    expect(serviceRequest).toHaveBeenCalledTimes(2);

    forgetOxyResolvesFor(ACTOR);
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    await resolveOxyIdentity({ handle: 'ana@remote.example' });
    expect(serviceRequest).toHaveBeenCalledTimes(4);
  });

  it('never keeps an answer whose ask began before a forget (a pre-Delete read)', async () => {
    let release: (value: unknown) => void = () => undefined;
    serviceRequest.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const before = resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    forgetOxyResolvesFor(ACTOR);
    release(answer());
    await before;

    serviceRequest.mockResolvedValue(answer());
    await resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });

  it('does not let a new caller join a read about a forgotten actor that is still in flight', async () => {
    let release: (value: unknown) => void = () => undefined;
    serviceRequest.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const before = resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    forgetOxyResolvesFor(ACTOR);
    serviceRequest.mockResolvedValueOnce(answer());
    const after = resolveOxyIdentity({ actorUri: ACTOR, protocol: 'activitypub' });
    release(answer());
    await Promise.all([before, after]);
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });
});
